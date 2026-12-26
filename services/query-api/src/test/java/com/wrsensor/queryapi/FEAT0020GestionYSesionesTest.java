package com.wrsensor.queryapi;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalManagementPort;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.web.reactive.socket.client.ReactorNettyWebSocketClient;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/** FEAT-0020 — puerto de gestión y sesiones WebSocket reales. Sin contenedores: el broker apunta a un puerto cerrado. */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = {
        "management.prometheus.metrics.export.enabled=true",
        "spring.rabbitmq.port=1",
        "spring.r2dbc.url=r2dbc:postgresql://localhost:1/wrsensor_ingestion"
})
class FEAT0020GestionYSesionesTest {

    private static final String RUTA_WS = "/ws/sensores/00000000-0000-4000-8000-00000000000a";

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

    private double sesiones() {
        return get(puertoGestion, "/actuator/prometheus").body().lines()
                .filter(l -> l.startsWith("wrsensor_ws_sesiones "))
                .mapToDouble(l -> Double.parseDouble(l.substring(l.indexOf(' ') + 1)))
                .findFirst().orElseThrow();
    }

    private void esperarSesiones(double esperadas, String cuando) {
        long limite = System.currentTimeMillis() + 10_000;
        while (sesiones() != esperadas && System.currentTimeMillis() < limite) {
            try {
                Thread.sleep(50);
            } catch (InterruptedException e) {
                throw new IllegalStateException(e);
            }
        }
        assertThat(sesiones()).as(cuando).isEqualTo(esperadas);
    }

    private reactor.core.Disposable abrir(int puerto, String path, reactor.core.publisher.Mono<Void> cierre) {
        return new ReactorNettyWebSocketClient()
                .execute(URI.create("ws://localhost:" + puerto + path),
                        sesion -> sesion.receive().then().and(cierre.then(sesion.close())))
                .subscribe();
    }

    @Test
    @DisplayName("FEAT-0020 AC-005: abrir un WebSocket sube wrsensor_ws_sesiones y cerrarlo desde el cliente la vuelve a 0")
    void ac005_cierreDelCliente() {
        assertThat(sesiones()).isZero();
        reactor.core.publisher.Sinks.Empty<Void> cerrar = reactor.core.publisher.Sinks.empty();

        abrir(puertoApi, RUTA_WS, cerrar.asMono());
        esperarSesiones(1, "abierta");
        cerrar.tryEmitEmpty();
        esperarSesiones(0, "cerrada con frame de cierre");
    }

    @Test
    @DisplayName("FEAT-0020 BR-005: con dos sesiones la métrica cuenta 2 y un corte sin frame de cierre también la baja")
    void br005_corteAbrupto() {
        reactor.core.Disposable a = abrir(puertoApi, RUTA_WS, reactor.core.publisher.Mono.never());
        esperarSesiones(1, "primera");
        reactor.core.Disposable b = abrir(puertoApi, RUTA_WS, reactor.core.publisher.Mono.never());
        esperarSesiones(2, "segunda");
        a.dispose();
        esperarSesiones(1, "cortada la primera");
        b.dispose();
        esperarSesiones(0, "cortadas las dos");
    }

    @Test
    @DisplayName("FEAT-0020 BR-001: el puerto de gestión no acepta el WebSocket de la API")
    void br001_gestionSinWebSocket() {
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> new ReactorNettyWebSocketClient()
                        .execute(URI.create("ws://localhost:" + puertoGestion + RUTA_WS), sesion -> sesion.close())
                        .block(java.time.Duration.ofSeconds(10)))
                .hasMessageContaining("404");
    }

    @Test
    @DisplayName("FEAT-0020 BR-005: un id de sensor inválido no cuenta como sesión")
    void br005_idInvalidoNoCuenta() {
        new ReactorNettyWebSocketClient()
                .execute(URI.create("ws://localhost:" + puertoApi + "/ws/sensores/no-es-uuid"),
                        sesion -> sesion.receive().then())
                .block(java.time.Duration.ofSeconds(10)); // el servidor cierra con 1008
        // en el hilo del test: bloquear en el event loop colgaría al cliente

        assertThat(sesiones()).isZero();
    }

    @Test
    @DisplayName("FEAT-0020 AC-006: con rutas que llevan UUID ninguna etiqueta contiene un UUID ni una IP")
    void ac006_etiquetas() {
        get(puertoApi, "/api/sensores/" + UUID.randomUUID() + "/lecturas");
        get(puertoApi, "/api/sensores/" + UUID.randomUUID() + "/actual");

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
