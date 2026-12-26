package com.wrsensor.sensorregistry;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalManagementPort;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.containers.RabbitMQContainer;
import org.testcontainers.utility.DockerImageName;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/** FEAT-0020 — puerto de gestión de sensor-registry (con Spring Security), Postgres y RabbitMQ reales. */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        properties = "management.prometheus.metrics.export.enabled=true")
class FEAT0020GestionIT {

    @SuppressWarnings("resource")
    private static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>(
            DockerImageName.parse("postgres:16-alpine"))
            .withDatabaseName("wrsensor").withUsername("wrsensor").withPassword("wrsensor");

    @SuppressWarnings("resource")
    private static final RabbitMQContainer RABBIT = new RabbitMQContainer(
            DockerImageName.parse("rabbitmq:3.13-management-alpine"));

    static {
        POSTGRES.start();
        RABBIT.start();
    }

    @DynamicPropertySource
    static void props(DynamicPropertyRegistry r) {
        r.add("spring.r2dbc.url", () -> "r2dbc:postgresql://" + POSTGRES.getHost() + ":"
                + POSTGRES.getFirstMappedPort() + "/wrsensor");
        r.add("spring.r2dbc.username", POSTGRES::getUsername);
        r.add("spring.r2dbc.password", POSTGRES::getPassword);
        r.add("spring.rabbitmq.host", RABBIT::getHost);
        r.add("spring.rabbitmq.port", RABBIT::getFirstMappedPort);
        r.add("spring.rabbitmq.username", RABBIT::getAdminUsername);
        r.add("spring.rabbitmq.password", RABBIT::getAdminPassword);
    }

    private static final HttpClient HTTP = HttpClient.newHttpClient();

    private static HttpResponse<String> get(int puerto, String path) {
        try {
            return HTTP.send(HttpRequest.newBuilder(URI.create("http://localhost:" + puerto + path)).build(),
                    HttpResponse.BodyHandlers.ofString());
        } catch (IOException e) {
            throw new IllegalStateException(e);
        } catch (InterruptedException e) {
            throw new IllegalStateException(e);
        }
    }

    @LocalServerPort
    int puertoApi;

    @LocalManagementPort
    int puertoGestion;

    @Test
    @DisplayName("FEAT-0020 AC-001: métricas en el puerto de gestión, no en el de la API, y /actuator/env no existe")
    void ac001_puertoDeGestion() {
        assertThat(puertoGestion).isNotEqualTo(puertoApi);
        HttpResponse<String> metricas = get(puertoGestion, "/actuator/prometheus");
        assertThat(metricas.statusCode()).isEqualTo(200);
        assertThat(metricas.body()).contains("jvm_memory_used_bytes");
        assertThat(get(puertoApi, "/actuator/prometheus").body()).doesNotContain("jvm_", "# HELP");
        assertThat(get(puertoGestion, "/actuator/env").statusCode()).isEqualTo(404);
        assertThat(get(puertoGestion, "/actuator").body())
                .contains("/actuator/health", "/actuator/prometheus")
                .doesNotContain("/actuator/env", "/actuator/info", "/actuator/metrics");
    }

    @Test
    @DisplayName("FEAT-0020 BR-001: el puerto de gestión no sirve las rutas de la API")
    void br001_gestionSoloActuator() {
        assertThat(get(puertoGestion, "/api/sensores").statusCode()).isEqualTo(404);
    }

    @Test
    @DisplayName("FEAT-0020 AC-006: con rutas que llevan UUID ninguna etiqueta contiene un UUID ni una IP")
    void ac006_etiquetas() {
        get(puertoApi, "/api/sensores/" + UUID.randomUUID());

        String metricas = get(puertoGestion, "/actuator/prometheus").body();
        assertThat(metricas.lines().filter(l -> !l.startsWith("#") && l.contains("{"))).isNotEmpty()
                .allSatisfy(linea -> {
                    String etiquetas = linea.substring(linea.indexOf('{'), linea.lastIndexOf('}'));
                    assertThat(etiquetas).doesNotContainPattern(
                            "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}");
                    if (!linea.startsWith("jvm_info")) { // version="25.0.5.1+2-LTS" no es una IP
                        assertThat(etiquetas).doesNotContainPattern("(\\d{1,3}\\.){3}\\d{1,3}|([0-9a-fA-F]{0,4}:){4,}");
                    }
                });
    }
}
