package com.wrsensor.sensorregistry;

import com.wrsensor.sensorregistry.infrastructure.adapter.in.web.dto.SensorListResponse;
import com.wrsensor.sensorregistry.infrastructure.seed.DevUserSeeder;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.r2dbc.core.DatabaseClient;
import org.springframework.test.web.reactive.server.WebTestClient;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.containers.RabbitMQContainer;
import org.testcontainers.utility.DockerImageName;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * FIX-0010 — seed de sensores de desarrollo contra Postgres real. Cada escenario usa una base
 * recien creada y arranca la app con su application.yml; el seed se enciende solo con
 * {@code REGISTRY_SEED_SENSORES}, igual que en docker-compose.dev.yml.
 */
class FIX0010SeedSensoresIT {

    private static final String SEED_ACTIVO = "--REGISTRY_SEED_SENSORES=classpath:seed-sensores-dev.sql";
    private static final Path CSV = Path.of("..", "..", "infra", "contratos", "sensores-dev.csv");

    @SuppressWarnings("resource")
    private static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>(
            DockerImageName.parse("postgres:16-alpine"))
            .withDatabaseName("wrsensor")
            .withUsername("wrsensor")
            .withPassword("wrsensor");

    @SuppressWarnings("resource")
    private static final RabbitMQContainer RABBIT = new RabbitMQContainer(
            DockerImageName.parse("rabbitmq:3.13-management-alpine"));

    @BeforeAll
    static void startContainers() {
        POSTGRES.start();
        RABBIT.start();
    }

    @AfterAll
    static void stopContainers() {
        POSTGRES.stop();
        RABBIT.stop();
    }

    private static String baseLimpia() throws Exception {
        String base = "fix0010_" + UUID.randomUUID().toString().replace("-", "");
        var r = POSTGRES.execInContainer("psql", "-U", "wrsensor", "-d", "wrsensor",
                "-c", "CREATE DATABASE " + base);
        assertThat(r.getExitCode()).as(r.getStderr()).isZero();
        return base;
    }

    private static ConfigurableApplicationContext arrancar(String base, String... extra) {
        List<String> args = new ArrayList<>(List.of(
                "--server.port=0",
                "--spring.r2dbc.url=r2dbc:postgresql://" + POSTGRES.getHost() + ":"
                        + POSTGRES.getFirstMappedPort() + "/" + base,
                "--spring.r2dbc.username=" + POSTGRES.getUsername(),
                "--spring.r2dbc.password=" + POSTGRES.getPassword(),
                "--spring.rabbitmq.host=" + RABBIT.getHost(),
                "--spring.rabbitmq.port=" + RABBIT.getFirstMappedPort(),
                "--spring.rabbitmq.username=" + RABBIT.getAdminUsername(),
                "--spring.rabbitmq.password=" + RABBIT.getAdminPassword()));
        args.addAll(List.of(extra));
        return new SpringApplicationBuilder(SensorRegistryApplication.class)
                .run(args.toArray(String[]::new));
    }

    private static List<Map<String, Object>> filas(ConfigurableApplicationContext app) {
        return app.getBean(DatabaseClient.class).sql("SELECT * FROM sensor ORDER BY codigo")
                .fetch().all().collectList().block();
    }

    private static List<String> codigoIdUnidad(List<Map<String, Object>> filas) {
        return filas.stream()
                .map(f -> f.get("codigo") + "," + f.get("id") + "," + f.get("unidad_medida"))
                .toList();
    }

    private static List<String> listaCompartida() throws IOException {
        List<String> lineas = Files.readAllLines(CSV, StandardCharsets.UTF_8).stream()
                .map(String::trim).filter(l -> !l.isEmpty()).toList();
        assertThat(lineas.getFirst()).isEqualTo("codigo,id,unidad");
        return lineas.subList(1, lineas.size());
    }

    @Test
    @DisplayName("FIX-0010 AC-005 BR-005: con el seed activo, los sensores (codigo, id, unidad) son los de la lista compartida y la API los lista")
    void ac005_seedCumpleLaListaCompartida() throws Exception {
        try (var app = arrancar(baseLimpia(), SEED_ACTIVO)) {
            assertThat(listaCompartida()).hasSize(6);
            assertThat(codigoIdUnidad(filas(app))).containsExactlyInAnyOrderElementsOf(listaCompartida());

            WebTestClient web = WebTestClient.bindToServer()
                    .baseUrl("http://localhost:" + app.getEnvironment().getProperty("local.server.port"))
                    .build();
            String token = TestTokens.login(web, DevUserSeeder.EMAIL_VIEWER, DevUserSeeder.DEV_PASSWORD_VIEWER);
            SensorListResponse lista = web.get().uri("/api/sensores")
                    .header("Authorization", "Bearer " + token)
                    .exchange().expectStatus().isOk()
                    .expectBody(SensorListResponse.class).returnResult().getResponseBody();
            assertThat(lista.items()).as("las filas del seed son sensores validos para el dominio").hasSize(6);
        }
    }

    @Test
    @DisplayName("FIX-0010 AC-006 BR-004: con la configuracion por default la tabla sensor queda vacia")
    void ac006_defaultTablaVacia() throws Exception {
        try (var app = arrancar(baseLimpia())) {
            assertThat(filas(app)).isEmpty();
        }
    }

    @Test
    @DisplayName("FIX-0010 AF-01: el seed desactivado (default) deja arrancar al registry sin crear sensores")
    void af01_seedDesactivadoArrancaSinSensores() throws Exception {
        String base = baseLimpia();
        try (var app = arrancar(base)) {
            assertThat(app.isActive()).isTrue();
            assertThat(filas(app)).isEmpty();
        }
        try (var app = arrancar(base)) {
            assertThat(filas(app)).as("tampoco al reiniciar").isEmpty();
        }
    }

    @Test
    @DisplayName("FIX-0010 AF-02: reiniciar con el seed activo no duplica ni pisa sensores existentes")
    void af02_reinicioNoDuplicaNiPisa() throws Exception {
        String base = baseLimpia();
        try (var app = arrancar(base, SEED_ACTIVO)) {
            app.getBean(DatabaseClient.class)
                    .sql("UPDATE sensor SET nombre = 'editado a mano', estado = 'MANTENIMIENTO' "
                            + "WHERE codigo = 'PARANA-ROSARIO'")
                    .fetch().rowsUpdated().block();
        }
        List<Map<String, Object>> antes;
        try (var app = arrancar(base)) {
            antes = filas(app);
        }
        try (var app = arrancar(base, SEED_ACTIVO)) {
            assertThat(filas(app)).hasSize(6).isEqualTo(antes);
        }
    }

    private static void sensorPreexistenteNoCambia(boolean verificarRegla) throws Exception {
        String base = baseLimpia();
        UUID otroId = UUID.fromString("00000000-0000-4000-8000-000000000010");
        List<Map<String, Object>> antes;
        try (var app = arrancar(base)) {
            app.getBean(DatabaseClient.class).sql("""
                    INSERT INTO sensor (
                        id, codigo, nombre, tipo, latitud, longitud, unidad_medida, estado,
                        histeresis, frecuencia_reporte_segundos, fecha_instalacion,
                        rango_normal_min, rango_normal_max, rango_warning_min, rango_warning_max,
                        rango_critical_min, rango_critical_max
                    ) VALUES ($1, 'PARANA-ROSARIO', 'previo', 'ARROYO', -1, -2, 'CENTIMETROS', 'INACTIVO',
                        0.5, 60, TIMESTAMP '2024-01-01 00:00:00', 4, 6, 2, 8, 0, 10)
                    """).bind(0, otroId).fetch().rowsUpdated().block();
            antes = filas(app);
        }
        assertThat(antes).hasSize(1);

        for (int arranque = 1; arranque <= 2; arranque++) {
            try (var app = arrancar(base, SEED_ACTIVO)) {
                List<Map<String, Object>> despues = filas(app);
                assertThat(despues).filteredOn(f -> "PARANA-ROSARIO".equals(f.get("codigo")))
                        .as("arranque %d: la fila previa queda intacta", arranque)
                        .containsExactlyElementsOf(antes);
                if (verificarRegla) {
                    assertThat(despues).as("arranque %d: 6 filas, sin codigos duplicados", arranque)
                            .hasSize(6).extracting(f -> f.get("codigo")).doesNotHaveDuplicates();
                    List<String> otros = listaCompartida().stream()
                            .filter(l -> !l.startsWith("PARANA-ROSARIO,")).toList();
                    assertThat(codigoIdUnidad(despues)).containsAll(otros);
                }
            }
        }
    }

    @Test
    @DisplayName("FIX-0010 AF-03: un sensor con el mismo codigo y otro id no se modifica al aplicar el seed")
    void af03_mismoCodigoOtroIdNoSeModifica() throws Exception {
        sensorPreexistenteNoCambia(false);
    }

    @Test
    @DisplayName("FIX-0010 AC-007 BR-006: dos arranques con el seed activo no cambian el sensor existente ni duplican codigos")
    void ac007_idempotenteYNoModifica() throws Exception {
        sensorPreexistenteNoCambia(true);
    }
}
