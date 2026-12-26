package com.wrsensor.ingestion;

import com.rabbitmq.client.Channel;
import com.rabbitmq.client.Connection;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import com.wrsensor.ingestion.domain.CircuitoResiliencia;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalManagementPort;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.r2dbc.core.DatabaseClient;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.containers.RabbitMQContainer;
import org.testcontainers.utility.DockerImageName;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.BooleanSupplier;
import java.util.regex.Pattern;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Integration test FEAT-0020 (ingestion-service): Postgres y RabbitMQ reales, registry HTTP falso y las
 * métricas leídas del puerto de gestión real.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = {
        "management.prometheus.metrics.export.enabled=true",
        "ingestion.ventana-segundos=3600",
        "ingestion.outbox.intervalo-ms=3600000",
        "ingestion.metricas.outbox-intervalo-ms=200",
        "ingestion.particiones.total=4",
        "ingestion.schema.tolerar-versiones-mayores=false",
        "ingestion.registry.circuito.fallos-para-abrir=3",
        "ingestion.registry.circuito.segundos-abierto=600"
})
class FEAT0020MainFlowIT {

    @SuppressWarnings("resource")
    private static final PostgreSQLContainer<?> DB = new PostgreSQLContainer<>(
            DockerImageName.parse(System.getenv().getOrDefault("IT_TIMESCALE_IMAGE", "postgres:16-alpine"))
                    .asCompatibleSubstituteFor("postgres"))
            .withDatabaseName("wrsensor_ingestion").withUsername("wrsensor").withPassword("wrsensor");

    @SuppressWarnings("resource")
    private static final RabbitMQContainer RABBIT = new RabbitMQContainer(
            DockerImageName.parse("rabbitmq:3.13-management-alpine"))
            .withPluginsEnabled("rabbitmq_consistent_hash_exchange");

    private static final Set<UUID> DESCONOCIDOS = ConcurrentHashMap.newKeySet();
    private static final Set<UUID> INACTIVOS = ConcurrentHashMap.newKeySet();
    private static final Set<UUID> SIN_RESPUESTA = ConcurrentHashMap.newKeySet();
    private static final HttpServer REGISTRY;

    static {
        try {
            REGISTRY = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
        REGISTRY.createContext("/api/auth/login", ex -> responder(ex, 200,
                "{\"token\":\"t\",\"rol\":\"VIEWER\",\"expiraEnSegundos\":3600}"));
        REGISTRY.createContext("/api/sensores/", ex -> {
            String path = ex.getRequestURI().getPath();
            UUID id = UUID.fromString(path.substring(path.lastIndexOf('/') + 1));
            if (SIN_RESPUESTA.contains(id)) {
                responder(ex, 500, "{}");
            } else if (DESCONOCIDOS.contains(id)) {
                responder(ex, 404, "");
            } else {
                responder(ex, 200, "{\"id\":\"" + id + "\",\"codigo\":\"S\",\"estado\":\""
                        + (INACTIVOS.contains(id) ? "INACTIVO" : "ACTIVO") + "\",\"unidadMedida\":\"METROS\","
                        + "\"rangoNormal\":{\"min\":4,\"max\":6},\"rangoWarning\":{\"min\":2,\"max\":8},"
                        + "\"rangoCritical\":{\"min\":0,\"max\":10}}");
            }
        });
        REGISTRY.start();
        DB.start();
        RABBIT.start();
    }

    @DynamicPropertySource
    static void props(DynamicPropertyRegistry r) {
        r.add("spring.r2dbc.url", () -> "r2dbc:postgresql://" + DB.getHost() + ":" + DB.getFirstMappedPort()
                + "/wrsensor_ingestion");
        r.add("spring.r2dbc.username", DB::getUsername);
        r.add("spring.r2dbc.password", DB::getPassword);
        r.add("spring.rabbitmq.host", RABBIT::getHost);
        r.add("spring.rabbitmq.port", RABBIT::getFirstMappedPort);
        r.add("spring.rabbitmq.username", RABBIT::getAdminUsername);
        r.add("spring.rabbitmq.password", RABBIT::getAdminPassword);
        r.add("ingestion.registry.base-url", () -> "http://localhost:" + REGISTRY.getAddress().getPort());
    }

    @AfterAll
    static void detener() {
        REGISTRY.stop(0);
    }

    private static void responder(HttpExchange ex, int status, String body) throws IOException {
        byte[] b = body.getBytes(StandardCharsets.UTF_8);
        ex.sendResponseHeaders(status, b.length == 0 ? -1 : b.length);
        ex.getResponseBody().write(b);
        ex.close();
    }

    @LocalServerPort
    int puertoApi;

    @LocalManagementPort
    int puertoGestion;

    @Autowired
    DatabaseClient db;

    @Autowired
    CircuitoResiliencia circuito;

    private Connection conexion;
    private Channel channel;

    @BeforeEach
    void conectar() throws Exception {
        circuito.reset();
        SIN_RESPUESTA.clear();
        com.rabbitmq.client.ConnectionFactory cf = new com.rabbitmq.client.ConnectionFactory();
        cf.setHost(RABBIT.getHost());
        cf.setPort(RABBIT.getFirstMappedPort());
        cf.setUsername(RABBIT.getAdminUsername());
        cf.setPassword(RABBIT.getAdminPassword());
        conexion = cf.newConnection();
        channel = conexion.createChannel();
        esperarHasta("los 4 consumers activos", () -> consumers() == 4);
    }

    @AfterEach
    void cerrar() throws Exception {
        conexion.close();
    }

    private long consumers() {
        long total = 0;
        for (int i = 0; i < 4; i++) {
            try (Channel ch = conexion.createChannel()) {
                total += ch.consumerCount("queue.sensor.lecturas.p" + i);
            } catch (Exception e) {
                return -1; // la cola todavía no está declarada
            }
        }
        return total;
    }

    private static void esperarHasta(String que, BooleanSupplier condicion) {
        long limite = System.currentTimeMillis() + 20_000;
        while (!condicion.getAsBoolean()) {
            assertThat(System.currentTimeMillis()).as("esperando: " + que).isLessThan(limite);
            dormir(50);
        }
    }

    private static void dormir(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException e) {
            throw new IllegalStateException(e);
        }
    }

    private FEAT0020Scrape scrape() {
        return FEAT0020Scrape.de(puertoGestion);
    }

    private static String lectura(UUID sensor, Instant ts, String valor, String version) {
        return "{\"sensorId\":\"" + sensor + "\",\"timestamp\":\"" + ts + "\",\"valor\":" + valor
                + ",\"unidadMedida\":\"METROS\"" + (version == null ? "" : ",\"schemaVersion\":\"" + version + "\"")
                + "}";
    }

    private static String lectura(UUID sensor) {
        return lectura(sensor, Instant.now(), "5.0", null);
    }

    private void publicar(UUID sensor, String cuerpo) {
        try {
            channel.basicPublish("sensor.lecturas", "lectura." + sensor, null,
                    cuerpo.getBytes(StandardCharsets.UTF_8));
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
    }

    /** Series de wrsensor_lecturas_total como "resultado/motivo" → total (sumando particiones). */
    private static Map<String, Double> porResultado(FEAT0020Scrape s) {
        Map<String, Double> m = new HashMap<>();
        s.series("wrsensor_lecturas_total").forEach(x -> m.merge(
                x.etiquetas().get("resultado") + "/" + x.etiquetas().get("motivo"), x.valor(), Double::sum));
        return m;
    }

    /** Publica y exige que la entrega sume exactamente 1, y solo en {@code esperado}. */
    private void entregaCuentaEn(String esperado, UUID sensor, String cuerpo) {
        Map<String, Double> antes = porResultado(scrape());
        double totalAntes = scrape().suma("wrsensor_lecturas_total");
        publicar(sensor, cuerpo);
        esperarHasta(esperado, () -> scrape().suma("wrsensor_lecturas_total") > totalAntes);
        dormir(300); // una segunda cuenta de la misma entrega aparecería acá
        Map<String, Double> delta = new HashMap<>();
        porResultado(scrape()).forEach((k, v) -> {
            double d = v - antes.getOrDefault(k, 0.0);
            if (d != 0) {
                delta.put(k, d);
            }
        });
        assertThat(delta).containsExactly(Map.entry(esperado, 1.0));
    }

    private void sql(String sentencia) {
        db.sql(sentencia).fetch().rowsUpdated().block();
    }

    private long filas(UUID sensor) {
        return db.sql("SELECT count(*) AS n FROM lectura WHERE sensor_id = $1").bind(0, sensor)
                .map((r, m) -> r.get("n", Long.class)).one().block();
    }

    @Test
    @DisplayName("FEAT-0020 Main Flow: una lectura publicada se guarda y aparece en las métricas del puerto de gestión")
    void mainFlow() {
        UUID sensor = UUID.randomUUID();
        double antes = scrape().suma("wrsensor_lecturas_total", "resultado", "persistida");
        double latenciaAntes = scrape().suma("wrsensor_lectura_latencia_seconds_count");
        double txAntes = scrape().suma("wrsensor_persistencia_transaccion_seconds_count");

        publicar(sensor, lectura(sensor));

        esperarHasta("persistida", () -> scrape().suma("wrsensor_lecturas_total", "resultado", "persistida") == antes + 1);
        assertThat(filas(sensor)).isEqualTo(1);
        FEAT0020Scrape s = scrape();
        assertThat(s.suma("wrsensor_lectura_latencia_seconds_count")).isEqualTo(latenciaAntes + 1);
        assertThat(s.suma("wrsensor_persistencia_transaccion_seconds_count")).isEqualTo(txAntes + 1);
        assertThat(s.series("wrsensor_lectura_latencia_seconds_bucket")).extracting(x -> x.etiquetas().get("le"))
                .contains("0.01", "2.5", "300.0", "+Inf");
        assertThat(s.series("wrsensor_persistencia_transaccion_seconds_bucket")).extracting(x -> x.etiquetas().get("le"))
                .contains("0.001", "0.0025", "10.0", "+Inf");
    }

    @Test
    @DisplayName("FEAT-0020 AC-001: métricas en el puerto de gestión, no en el de la API, y /actuator/env no existe")
    void ac001_puertoDeGestion() {
        assertThat(puertoGestion).isNotEqualTo(puertoApi);
        assertThat(scrape().series("jvm_memory_used_bytes")).isNotEmpty();
        assertThat(FEAT0020Scrape.get(puertoApi, "/actuator/prometheus").body()).doesNotContain("jvm_", "# HELP");
        assertThat(FEAT0020Scrape.get(puertoGestion, "/actuator/env").statusCode()).isEqualTo(404);
        assertThat(FEAT0020Scrape.get(puertoGestion, "/actuator/beans").statusCode()).isEqualTo(404);
        assertThat(FEAT0020Scrape.get(puertoGestion, "/actuator").body())
                .contains("/actuator/health", "/actuator/prometheus")
                .doesNotContain("/actuator/env", "/actuator/info", "/actuator/metrics");
    }

    @Test
    @DisplayName("FEAT-0020 BR-001: el puerto de gestión no sirve las rutas de la API")
    void br001_gestionSoloActuator() {
        assertThat(FEAT0020Scrape.get(puertoGestion, "/api/ingestion/resiliencia").statusCode()).isEqualTo(404);
    }

    @Test
    @DisplayName("FEAT-0020 AC-003: nueva, repetida, fuera de rango y cada motivo de rechazo suman 1 en su resultado; la latencia suma 2")
    void ac003_resultadosYMotivos() {
        assertThat(scrape().series("wrsensor_lecturas_total"))
                .as("4 particiones x (3 resultados + 7 motivos + OTRO), desde el arranque").hasSize(44);
        double latenciaAntes = scrape().suma("wrsensor_lectura_latencia_seconds_count");

        UUID nuevo = UUID.randomUUID();
        String mensaje = lectura(nuevo);
        entregaCuentaEn("persistida/ninguno", nuevo, mensaje);
        entregaCuentaEn("duplicada/ninguno", nuevo, mensaje);
        entregaCuentaEn("error_sensor/ninguno", nuevo, lectura(nuevo, Instant.now(), "99.0", null));
        entregaCuentaEn("rechazada/PAYLOAD_INVALID", nuevo, "{\"sensorId\":\"no-es-uuid\"}");

        UUID desconocido = UUID.randomUUID();
        DESCONOCIDOS.add(desconocido);
        entregaCuentaEn("rechazada/SENSOR_UNKNOWN", desconocido, lectura(desconocido));
        UUID inactivo = UUID.randomUUID();
        INACTIVOS.add(inactivo);
        entregaCuentaEn("rechazada/SENSOR_INACTIVE", inactivo, lectura(inactivo));
        entregaCuentaEn("rechazada/TIMESTAMP_OUT_OF_WINDOW", nuevo,
                lectura(nuevo, Instant.now().minusSeconds(7200), "5.0", null));
        entregaCuentaEn("rechazada/SCHEMA_UNSUPPORTED", nuevo, lectura(nuevo, Instant.now(), "5.0", "2.0"));
        UUID sinRegistry = UUID.randomUUID();
        SIN_RESPUESTA.add(sinRegistry);
        entregaCuentaEn("rechazada/REGISTRY_UNAVAILABLE", sinRegistry, lectura(sinRegistry));
        sql("ALTER TABLE lectura RENAME TO lectura_fuera");
        try {
            entregaCuentaEn("rechazada/INFRA_ERROR", nuevo, lectura(nuevo));
        } finally {
            sql("ALTER TABLE lectura_fuera RENAME TO lectura");
        }

        assertThat(scrape().suma("wrsensor_lectura_latencia_seconds_count") - latenciaAntes)
                .as("solo la nueva y la de error_sensor").isEqualTo(2);
    }

    @Test
    @DisplayName("FEAT-0020 AC-004: con el registry caído se ven el circuito abierto, la caché, el pool y el outbox con su antigüedad")
    void ac004_dependencias() {
        sql("DELETE FROM outbox_alerta");
        double aciertosAntes = scrape().suma("wrsensor_cache_sensores_total", "resultado", "acierto");
        double refrescosAntes = scrape().suma("wrsensor_cache_sensores_total", "resultado", "refresco");
        UUID cacheado = UUID.randomUUID();
        entregaCuentaEn("persistida/ninguno", cacheado, lectura(cacheado));

        for (int i = 0; i < 3; i++) {
            UUID caido = UUID.randomUUID();
            SIN_RESPUESTA.add(caido);
            entregaCuentaEn("rechazada/REGISTRY_UNAVAILABLE", caido, lectura(caido));
        }
        entregaCuentaEn("persistida/ninguno", cacheado, lectura(cacheado)); // sale de la caché

        insertarOutbox("PENDIENTE", 120);
        insertarOutbox("PENDIENTE", 1);
        insertarOutbox("ENVIANDO", 300);
        for (int i = 0; i < 3; i++) {
            insertarOutbox("FALLIDO", 9000);
        }
        insertarOutbox("ENVIADO", 9000);
        esperarHasta("muestreo del outbox", () -> scrape().suma("wrsensor_outbox_filas") == 6);

        FEAT0020Scrape s = scrape();
        assertThat(s.suma("wrsensor_circuito_estado", "estado", "abierto")).isEqualTo(1);
        assertThat(s.suma("wrsensor_circuito_estado", "estado", "cerrado")).isZero();
        assertThat(s.suma("wrsensor_circuito_estado", "estado", "semiabierto")).isZero();
        assertThat(s.suma("wrsensor_cache_sensores_total", "resultado", "acierto")).isEqualTo(aciertosAntes + 1);
        assertThat(s.suma("wrsensor_cache_sensores_total", "resultado", "refresco")).isEqualTo(refrescosAntes + 1);
        for (String pool : List.of("acquired", "idle", "pending", "allocated", "max_allocated")) {
            assertThat(s.series("r2dbc_pool_" + pool + "_connections")).as(pool).isNotEmpty();
        }
        assertThat(s.suma("r2dbc_pool_max_allocated_connections")).isEqualTo(10);
        assertThat(s.suma("wrsensor_outbox_filas", "estado", "pendiente")).isEqualTo(2);
        assertThat(s.suma("wrsensor_outbox_filas", "estado", "enviando")).isEqualTo(1);
        assertThat(s.suma("wrsensor_outbox_filas", "estado", "fallido")).isEqualTo(3);
        assertThat(s.suma("wrsensor_outbox_antiguedad_seconds")).isBetween(300.0, 330.0);
        sql("DELETE FROM outbox_alerta");
    }

    private void insertarOutbox(String estado, int segundos) {
        sql("INSERT INTO outbox_alerta (sensor_id, routing_key, payload, estado, creado_en) VALUES ('"
                + UUID.randomUUID() + "', 'alerta.test', '{}', '" + estado + "', now() - interval '" + segundos
                + " seconds')");
    }

    @Test
    @DisplayName("FEAT-0020 AF-02: con la consulta del outbox fallando las métricas quedan en NaN, la ingesta sigue y el muestreo se recupera")
    void af02_outboxCaido() {
        esperarHasta("primer muestreo", () -> !Double.isNaN(scrape().suma("wrsensor_outbox_antiguedad_seconds")));
        sql("ALTER TABLE outbox_alerta RENAME TO outbox_fuera");
        try {
            esperarHasta("NaN", () -> Double.isNaN(scrape().suma("wrsensor_outbox_antiguedad_seconds")));
            assertThat(scrape().series("wrsensor_outbox_filas")).hasSize(3)
                    .allSatisfy(x -> assertThat(x.valor()).isNaN());
            UUID sensor = UUID.randomUUID();
            entregaCuentaEn("persistida/ninguno", sensor, lectura(sensor));
            assertThat(filas(sensor)).isEqualTo(1);
        } finally {
            sql("ALTER TABLE outbox_fuera RENAME TO outbox_alerta");
        }
        esperarHasta("recuperado", () -> !Double.isNaN(scrape().suma("wrsensor_outbox_antiguedad_seconds"))
                && !Double.isNaN(scrape().suma("wrsensor_outbox_filas")));
    }

    @Test
    @DisplayName("FEAT-0020 AC-006: con tráfico de varios sensores ninguna etiqueta lleva UUID ni IP y las propias son de conjuntos cerrados")
    void ac006_etiquetas() {
        for (int i = 0; i < 4; i++) {
            UUID sensor = UUID.randomUUID();
            entregaCuentaEn("persistida/ninguno", sensor, lectura(sensor));
            FEAT0020Scrape.get(puertoApi, "/api/ingestion/resiliencia");
            FEAT0020Scrape.get(puertoApi, "/api/no-existe/" + sensor);
        }
        Pattern uuid = Pattern.compile("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}");
        Pattern ip = Pattern.compile("(\\d{1,3}\\.){3}\\d{1,3}|([0-9a-fA-F]{0,4}:){4,}");
        Map<String, Set<String>> propias = Map.of(
                "resultado", Set.of("persistida", "duplicada", "error_sensor", "rechazada",
                        "acierto", "refresco", "vencida"),
                "motivo", Set.of("ninguno", "OTRO", "PAYLOAD_INVALID", "SENSOR_UNKNOWN", "SENSOR_INACTIVE",
                        "TIMESTAMP_OUT_OF_WINDOW", "INFRA_ERROR", "SCHEMA_UNSUPPORTED", "REGISTRY_UNAVAILABLE"),
                "particion", Set.of("0", "1", "2", "3"),
                "estado", Set.of("cerrado", "abierto", "semiabierto", "pendiente", "enviando", "fallido"));

        assertThat(scrape().muestras()).isNotEmpty().allSatisfy(m -> m.etiquetas().forEach((clave, valor) -> {
            assertThat(valor).as(m.nombre() + " " + clave).doesNotContainPattern(uuid);
            if (!m.nombre().equals("jvm_info")) { // version="25.0.5.1+2-LTS" no es una IP
                assertThat(valor).as(m.nombre() + " " + clave).doesNotContainPattern(ip);
            }
            if (m.nombre().startsWith("wrsensor_") && !clave.equals("le")) {
                assertThat(propias).as(m.nombre()).containsKey(clave);
                assertThat(propias.get(clave)).as(m.nombre() + " " + clave).contains(valor);
            }
        }));
    }
}
