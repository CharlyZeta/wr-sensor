package com.wrsensor.gateway;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.yaml.snakeyaml.Yaml;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * FIX-0010 — configuracion de despliegue (Dockerfile del gateway, puertos, Compose y activacion del
 * seed). Verifica los archivos sin Docker: que la imagen se construya de verdad se comprueba en la
 * corrida real del stack.
 */
class FIX0010DespliegueTest {

    private static final Path RAIZ = Path.of("..", "..").toAbsolutePath().normalize();
    private static final String COMPOSE = "docker-compose.yml";
    private static final String COMPOSE_DEV = "docker-compose.dev.yml";
    private static final Map<String, Integer> PUERTOS =
            Map.of("data-simulator", 8081, "query-api", 8082, "alerting-service", 8083);

    /** {@code ${VARIABLE:default}} */
    private static final Pattern PLACEHOLDER = Pattern.compile("^\\$\\{([A-Z0-9_]+):(.*)}$");

    private static String leer(String relativo) throws IOException {
        Path p = RAIZ.resolve(relativo);
        assertThat(p).as("existe " + relativo).exists();
        return Files.readString(p, StandardCharsets.UTF_8);
    }

    private static Map<?, ?> yaml(String relativo) throws IOException {
        return new Yaml().load(leer(relativo));
    }

    private static Object en(Object nodo, String... ruta) {
        for (String clave : ruta) {
            if (!(nodo instanceof Map<?, ?> mapa)) return null;
            nodo = mapa.get(clave);
        }
        return nodo;
    }

    private static String applicationYml(String servicio) {
        return "services/" + servicio + "/src/main/resources/application.yml";
    }

    private static Matcher placeholder(Object valor, String contexto) {
        Matcher m = PLACEHOLDER.matcher(String.valueOf(valor));
        assertThat(m.matches()).as(contexto + " debe ser ${VARIABLE:default}, fue: " + valor).isTrue();
        return m;
    }

    private static int puertoServidor(String servicio) throws IOException {
        Matcher m = placeholder(en(yaml(applicationYml(servicio)), "server", "port"),
                servicio + " server.port");
        assertThat(m.group(1)).as(servicio + ": puerto configurable por entorno").isEqualTo("SERVER_PORT");
        return Integer.parseInt(m.group(2));
    }

    /** Fuentes de los COPY del contexto de build (excluye COPY --from=). */
    private static List<String> fuentesCopy(String dockerfile) {
        List<String> fuentes = new ArrayList<>();
        for (String linea : dockerfile.lines().map(String::trim).toList()) {
            if (!linea.startsWith("COPY ") || linea.contains("--from=")) continue;
            List<String> partes = Stream.of(linea.substring(5).trim().split("\\s+"))
                    .filter(t -> !t.startsWith("--")).toList();
            fuentes.addAll(partes.subList(0, partes.size() - 1));
        }
        return fuentes;
    }

    @Test
    @DisplayName("FIX-0010 BR-001: el Dockerfile del gateway copia el jar desde una ruta relativa a la raiz")
    void br001_jarRelativoALaRaiz() throws IOException {
        Map<?, ?> compose = yaml(COMPOSE);
        assertThat(en(compose, "services", "api-gateway", "build", "context")).isEqualTo(".");
        assertThat(en(compose, "services", "api-gateway", "build", "dockerfile"))
                .isEqualTo("services/api-gateway/Dockerfile");

        List<String> jars = fuentesCopy(leer("services/api-gateway/Dockerfile")).stream()
                .filter(f -> f.endsWith(".jar")).toList();
        assertThat(jars).containsExactly("services/api-gateway/target/*.jar");
    }

    @Test
    @DisplayName("FIX-0010 AC-002: todo lo que copia la imagen del gateway existe en el contexto de build")
    void ac002_fuentesExistenEnElContexto() throws IOException {
        List<String> fuentes = fuentesCopy(leer("services/api-gateway/Dockerfile"));
        assertThat(fuentes).isNotEmpty();
        for (String fuente : fuentes) {
            // target/*.jar lo genera el empaquetado Maven: se exige el modulo que lo produce.
            String exigido = fuente.endsWith("target/*.jar")
                    ? fuente.replace("target/*.jar", "pom.xml") : fuente;
            assertThat(RAIZ.resolve(exigido)).as("COPY " + fuente + " (contexto: raiz del repo)").exists();
        }
        Path ignore = RAIZ.resolve(".dockerignore");
        if (Files.exists(ignore)) {
            assertThat(Files.readAllLines(ignore)).as(".dockerignore no excluye el jar")
                    .noneMatch(l -> !l.startsWith("#") && l.contains("target"));
        }
    }

    @Test
    @DisplayName("FIX-0010 BR-002: data-simulator, query-api y alerting-service escuchan en 8081, 8082 y 8083 por default, configurable")
    void br002_puertosPorDefault() throws IOException {
        for (var e : PUERTOS.entrySet()) {
            assertThat(puertoServidor(e.getKey())).as(e.getKey()).isEqualTo(e.getValue());
        }
    }

    @Test
    @DisplayName("FIX-0010 AC-003 BR-002: el puerto de cada servicio coincide con el destino del gateway y con el override")
    void ac003_puertosCoinciden() throws IOException {
        Map<?, ?> compose = yaml(COMPOSE);
        Map<?, ?> dev = yaml(COMPOSE_DEV);

        for (String servicio : PUERTOS.keySet()) {
            int puerto = puertoServidor(servicio);
            List<?> publicados = (List<?>) en(dev, "services", servicio, "ports");
            assertThat(publicados).as("override de " + servicio).hasSize(1);
            assertThat(String.valueOf(publicados.getFirst())).as("lado contenedor de " + servicio)
                    .endsWith(":" + puerto);
            for (Map<?, ?> archivo : List.of(compose, dev)) {
                assertThat(en(archivo, "services", servicio, "environment", "SERVER_PORT"))
                        .as("Compose no pisa el puerto de " + servicio).isNull();
            }
        }

        Map<String, List<String>> destinos = new LinkedHashMap<>();
        List<?> rutas = (List<?>) en(yaml(applicationYml("api-gateway")), "gateway", "rutas");
        for (Object ruta : rutas) {
            String url = placeholder(en(ruta, "destino"), "destino").group(2);
            destinos.computeIfAbsent(java.net.URI.create(url).getHost(), h -> new ArrayList<>()).add(url);
        }
        // data-simulator no es destino del gateway: solo se exige el override.
        for (String servicio : List.of("query-api", "alerting-service")) {
            int puerto = puertoServidor(servicio);
            assertThat(destinos.get(servicio)).as("rutas del gateway a " + servicio).isNotEmpty()
                    .allMatch(u -> java.net.URI.create(u).getPort() == puerto);
        }
        Map<?, ?> env = (Map<?, ?>) en(compose, "services", "api-gateway", "environment");
        assertThat(env.get("QUERY_API_URL")).isEqualTo("http://query-api:" + puertoServidor("query-api"));
        assertThat(env.get("ALERTING_URL"))
                .isEqualTo("http://alerting-service:" + puertoServidor("alerting-service"));
    }

    private static void queryApiApuntaAlRegistry() throws IOException {
        Object puertoRegistry = en(yaml(applicationYml("sensor-registry")), "server", "port");
        int puerto = puertoRegistry == null ? 8080 : puertoServidor("sensor-registry");
        assertThat(en(yaml(COMPOSE), "services", "query-api", "environment", "REGISTRY_URL"))
                .isEqualTo("http://sensor-registry:" + puerto);
    }

    @Test
    @DisplayName("FIX-0010 BR-003: query-api recibe REGISTRY_URL en docker-compose.yml")
    void br003_registryUrl() throws IOException {
        assertThat((Map<?, ?>) en(yaml(COMPOSE), "services", "query-api", "environment"))
                .matches(env -> env.containsKey("REGISTRY_URL"), "define REGISTRY_URL");
    }

    @Test
    @DisplayName("FIX-0010 AC-004 BR-003: REGISTRY_URL de query-api apunta a sensor-registry y su puerto")
    void ac004_registryUrlApuntaAlRegistry() throws IOException {
        queryApiApuntaAlRegistry();
    }

    @Test
    @DisplayName("FIX-0010 BR-004: el seed esta apagado por default y solo docker-compose.dev.yml lo activa")
    void br004_seedSoloEnDesarrollo() throws IOException {
        String yml = applicationYml("sensor-registry");
        assertThat(en(yaml(yml), "spring", "sql", "init", "data-locations"))
                .isEqualTo("${REGISTRY_SEED_SENSORES:}");

        assertThat(en(yaml(COMPOSE_DEV), "services", "sensor-registry", "environment",
                "REGISTRY_SEED_SENSORES")).isEqualTo("classpath:seed-sensores-dev.sql");
        assertThat(RAIZ.resolve("services/sensor-registry/src/main/resources/seed-sensores-dev.sql"))
                .exists();

        for (String archivo : List.of(COMPOSE, yml, "services/sensor-registry/Dockerfile")) {
            assertThat(leer(archivo)).as(archivo + " no activa el seed")
                    .doesNotContain("seed-sensores-dev");
        }
        assertThat(leer(COMPOSE)).doesNotContain("REGISTRY_SEED_SENSORES");
    }

    @Test
    @DisplayName("FIX-0010 BR-007: el seed es SQL; no agrega JPA/JDBC, ni codigo bloqueante que inserte sensores")
    void br007_sinCodigoBloqueante() throws IOException {
        assertThat(leer("services/sensor-registry/pom.xml"))
                .doesNotContain("starter-data-jpa", "starter-jdbc", "hibernate", "<artifactId>postgresql</artifactId>");

        Path main = RAIZ.resolve("services/sensor-registry/src/main/java");
        Path seed = main.resolve("com/wrsensor/sensorregistry/infrastructure/seed");
        try (Stream<Path> clases = Files.walk(seed)) {
            for (Path clase : clases.filter(p -> p.toString().endsWith(".java")).toList()) {
                assertThat(Files.readString(clase)).as(clase.getFileName() + " no inserta sensores")
                        .doesNotContainPattern("(?i)INSERT\\s+INTO\\s+sensor\\b")
                        .doesNotContain("SaveSensorPort", "CreateSensorUseCase", "seed-sensores-dev");
            }
        }
        try (Stream<Path> clases = Files.walk(main)) {
            for (Path clase : clases.filter(p -> p.toString().endsWith(".java")).toList()) {
                assertThat(Files.readString(clase)).as(clase.getFileName() + " no carga el seed a mano")
                        .doesNotContain("seed-sensores-dev");
            }
        }
    }
}
