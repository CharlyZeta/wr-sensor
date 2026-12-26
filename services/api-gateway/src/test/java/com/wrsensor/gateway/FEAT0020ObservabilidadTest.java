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
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * FEAT-0020 — Compose, Prometheus, RabbitMQ y tablero verificados sobre los archivos, sin Docker: que
 * los 7 destinos estén activos y los paneles tengan datos se comprueba en el stack real.
 */
class FEAT0020ObservabilidadTest {

    private static final Path RAIZ = Path.of("..", "..").toAbsolutePath().normalize();
    private static final List<String> SERVICIOS = List.of("sensor-registry", "data-simulator",
            "query-api", "alerting-service", "api-gateway", "ingestion-service");
    private static final Pattern PUERTO_GESTION = Pattern.compile("^\\$\\{MANAGEMENT_PORT:(\\d+)}$");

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

    private static Map<?, ?> compose() throws IOException {
        return (Map<?, ?>) yaml("docker-compose.yml").get("services");
    }

    private static Map<String, Integer> puertosDeGestion() throws IOException {
        Map<String, Integer> puertos = new LinkedHashMap<>();
        for (String s : SERVICIOS) {
            Object valor = en(yaml("services/" + s + "/src/main/resources/application.yml"),
                    "management", "server", "port");
            Matcher m = PUERTO_GESTION.matcher(String.valueOf(valor));
            assertThat(m.matches()).as(s + " management.server.port configurable: " + valor).isTrue();
            puertos.put(s, Integer.parseInt(m.group(1)));
        }
        return puertos;
    }

    private static Map<String, Map<?, ?>> jobs() throws IOException {
        Map<String, Map<?, ?>> jobs = new LinkedHashMap<>();
        for (Object o : (List<?>) yaml("infra/prometheus/prometheus.yml").get("scrape_configs")) {
            Map<?, ?> job = (Map<?, ?>) o;
            jobs.put(String.valueOf(job.get("job_name")), job);
        }
        return jobs;
    }

    @Test
    @DisplayName("FEAT-0020 BR-001: cada servicio expone solo health y prometheus en un puerto propio distinto del de la API")
    void br001_puertoPropioYExposicion() throws IOException {
        assertThat(puertosDeGestion().values()).doesNotHaveDuplicates();
        for (String s : SERVICIOS) {
            Map<?, ?> yml = yaml("services/" + s + "/src/main/resources/application.yml");
            assertThat(en(yml, "management", "endpoints", "web", "exposure", "include")).as(s)
                    .isEqualTo("health,prometheus");
            assertThat(String.valueOf(en(yml, "server", "port")))
                    .doesNotContain(String.valueOf(puertosDeGestion().get(s)));
        }
    }

    @Test
    @DisplayName("FEAT-0020 AC-002: docker-compose.yml no publica ningún puerto de gestión ni el 15692 de RabbitMQ")
    void ac002_composeNoPublicaGestion() throws IOException {
        Set<Integer> prohibidos = new LinkedHashSet<>(puertosDeGestion().values());
        prohibidos.add(15692);
        for (var entrada : compose().entrySet()) {
            Object puertos = en(entrada.getValue(), "ports");
            if (puertos == null) continue;
            for (Object publicado : (List<?>) puertos) {
                Matcher numeros = Pattern.compile("\\d+").matcher(String.valueOf(publicado));
                while (numeros.find()) {
                    assertThat(Integer.parseInt(numeros.group()))
                            .as(entrada.getKey() + " publica " + publicado).isNotIn(prohibidos);
                }
            }
            assertThat(en(entrada.getValue(), "network_mode")).as(entrada.getKey() + " network_mode").isNull();
        }
    }

    @Test
    @DisplayName("FEAT-0020 AF-01: solo prometheus y grafana dependen del perfil observabilidad; el resto levanta igual")
    void af01_perfilOpcional() throws IOException {
        for (var entrada : compose().entrySet()) {
            boolean observabilidad = List.of("prometheus", "grafana").contains(entrada.getKey());
            assertThat(en(entrada.getValue(), "profiles")).as("profiles de " + entrada.getKey())
                    .isEqualTo(observabilidad ? List.of("observabilidad") : null);
            if (!observabilidad) {
                assertThat(String.valueOf(en(entrada.getValue(), "depends_on"))).as(entrada.getKey() + " depends_on")
                        .doesNotContain("prometheus", "grafana");
            }
        }
        assertThat(compose().keySet().stream().map(String::valueOf)).contains("prometheus", "grafana");
    }

    @Test
    @DisplayName("FEAT-0020 Main Flow: Prometheus tiene los 7 jobs con el puerto de gestión de cada servicio y RabbitMQ expone sus colas")
    void mainFlow_scrapeYPlugin() throws IOException {
        Map<String, Map<?, ?>> jobs = jobs();
        assertThat(jobs.keySet()).containsExactlyInAnyOrder("sensor-registry", "data-simulator", "query-api",
                "alerting-service", "api-gateway", "ingestion-service", "rabbitmq");
        for (var servicio : puertosDeGestion().entrySet()) {
            Map<?, ?> job = jobs.get(servicio.getKey());
            assertThat(job.get("metrics_path")).isEqualTo("/actuator/prometheus");
            if (job.get("dns_sd_configs") instanceof List<?> dns) {
                assertThat(en(dns.get(0), "port")).as(servicio.getKey()).isEqualTo(servicio.getValue());
                assertThat(en(dns.get(0), "names")).isEqualTo(List.of(servicio.getKey()));
            } else {
                Object estaticos = ((List<?>) job.get("static_configs")).get(0);
                assertThat(en(estaticos, "targets")).isEqualTo(
                        List.of(servicio.getKey() + ":" + servicio.getValue()));
            }
        }
        Map<?, ?> rabbit = jobs.get("rabbitmq");
        assertThat(en(((List<?>) rabbit.get("static_configs")).get(0), "targets"))
                .isEqualTo(List.of("rabbitmq:15692"));
        assertThat(rabbit.get("metrics_path")).isEqualTo("/metrics/detailed");
        assertThat(en(rabbit, "params", "family")).isEqualTo(List.of("queue_coarse_metrics"));
        assertThat(leer("infra/rabbitmq/enabled_plugins"))
                .containsPattern("(?m)^\\[.*\\brabbitmq_prometheus\\b.*]\\.");
    }

    @Test
    @DisplayName("FEAT-0020 AC-008: Grafana en 127.0.0.1, lectura sin login y datasource y tablero provisionados desde el repo (parte estática)")
    void ac008_grafanaProvisionada() throws IOException {
        Object grafana = compose().get("grafana");
        assertThat(en(grafana, "ports")).isEqualTo(List.of("127.0.0.1:3000:3000"));
        assertThat(en(grafana, "environment", "GF_AUTH_ANONYMOUS_ENABLED")).isEqualTo("true");
        assertThat(en(grafana, "environment", "GF_AUTH_ANONYMOUS_ORG_ROLE")).isEqualTo("Viewer");
        assertThat(String.valueOf(en(grafana, "environment", "GF_SECURITY_ADMIN_PASSWORD")))
                .startsWith("${GRAFANA_ADMIN_PASSWORD");
        assertThat(en(compose().get("prometheus"), "ports")).isNull();
        assertThat(String.valueOf(en(compose().get("prometheus"), "command")))
                .contains("--storage.tsdb.retention.time=7d");
        assertThat(en(yaml("infra/prometheus/prometheus.yml"), "global", "scrape_interval")).isEqualTo("5s");

        Object datasource = ((List<?>) yaml("infra/grafana/provisioning/datasources/prometheus.yml")
                .get("datasources")).get(0);
        Matcher uids = Pattern.compile("\"datasource\"\\s*:\\s*\\{[^}]*?\"uid\"\\s*:\\s*\"([^\"]+)\"").matcher(tablero());
        int referencias = 0;
        while (uids.find()) {
            assertThat(uids.group(1)).isEqualTo(en(datasource, "uid"));
            referencias++;
        }
        assertThat(referencias).isPositive();
        assertThat(String.valueOf(en(grafana, "volumes"))).contains("./infra/grafana/dashboards:/etc/grafana/dashboards",
                "./infra/grafana/provisioning/datasources", "./infra/grafana/provisioning/dashboards");
    }

    private static String tablero() throws IOException {
        return leer("infra/grafana/dashboards/wr-sensor.json");
    }

    private static List<String> consultas() throws IOException {
        List<String> consultas = new ArrayList<>();
        Matcher m = Pattern.compile("\"expr\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\"").matcher(tablero());
        while (m.find()) {
            consultas.add(m.group(1).replace("\\\"", "\""));
        }
        assertThat(consultas).isNotEmpty();
        return consultas;
    }

    @Test
    @DisplayName("FEAT-0020 AC-005: toda consulta del tablero sobre http_server_requests excluye /ws")
    void ac005_latenciaSinWebSocket() throws IOException {
        List<String> http = consultas().stream().filter(c -> c.contains("http_server_requests")).toList();
        assertThat(http).isNotEmpty().allSatisfy(consulta -> {
            // cada selector de la consulta, no solo alguno, tiene que filtrar
            Matcher selector = Pattern.compile("http_server_requests\\w*(\\{[^}]*})?").matcher(consulta);
            while (selector.find()) {
                assertThat(String.valueOf(selector.group(1))).as(consulta).containsPattern("uri!~\"/ws/\\.\\*[|\"]");
            }
        });
    }

    @Test
    @DisplayName("FEAT-0020 BR-006: toda métrica wrsensor_* del tablero está en la tabla 'Métricas propias' del contract")
    void br006_tableroUsaMetricasDeclaradas() throws IOException {
        String contract = leer("contracts/FEAT-0020.md");
        String seccion = contract.substring(contract.indexOf("### Métricas propias"),
                contract.indexOf("### Dónde se mide"));
        Set<String> declaradas = new LinkedHashSet<>();
        Matcher fila = Pattern.compile("(?m)^\\| `(wrsensor_\\w+)` \\|").matcher(seccion);
        while (fila.find()) {
            declaradas.add(fila.group(1));
        }
        assertThat(declaradas).hasSize(10);

        for (String consulta : consultas()) {
            Matcher usada = Pattern.compile("wrsensor_\\w+").matcher(consulta);
            while (usada.find()) {
                assertThat(usada.group().replaceFirst("_(bucket|count|sum)$", "")).as(consulta).isIn(declaradas);
            }
        }
    }
}
