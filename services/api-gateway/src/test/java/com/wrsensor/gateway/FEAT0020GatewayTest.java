package com.wrsensor.gateway;

import com.wrsensor.gateway.domain.RateLimiterEnMemoria;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalManagementPort;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.web.reactive.socket.client.ReactorNettyWebSocketClient;
import reactor.netty.DisposableServer;
import reactor.netty.http.server.HttpServer;
import reactor.netty.http.server.WebsocketServerSpec;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * FEAT-0020 — gateway real en puertos aleatorios, sin contenedores: los destinos REST están caídos y
 * el WebSocket lo atiende un stub en proceso.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = {
        "management.prometheus.metrics.export.enabled=true",
        "REGISTRY_URL=http://127.0.0.1:1",
        "gateway.rate-limit.clases.lectura.peticiones=2",
        "gateway.rate-limit.clases.lectura.burst=2",
        "gateway.rate-limit.clases.lectura.ventana-segundos=3600"
})
class FEAT0020GatewayTest {

    private static final Pattern UUID_RE =
            Pattern.compile("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}");
    private static final Pattern IP_RE = Pattern.compile("(\\d{1,3}\\.){3}\\d{1,3}|([0-9a-fA-F]{0,4}:){4,}");
    private static final Pattern ETIQUETA = Pattern.compile("(\\w+)=\"((?:[^\"\\\\]|\\\\.)*)\"");
    private static final HttpClient HTTP = HttpClient.newHttpClient();

    private static final DisposableServer STUB_WS = HttpServer.create().host("127.0.0.1").port(0)
            .route(r -> r.ws(req -> true,
                    (in, out) -> in.receive().then(), WebsocketServerSpec.builder().build()))
            .bindNow();

    @DynamicPropertySource
    static void props(DynamicPropertyRegistry r) {
        r.add("QUERY_API_URL", () -> "http://127.0.0.1:" + STUB_WS.port());
        r.add("ALERTING_URL", () -> "http://127.0.0.1:" + STUB_WS.port());
    }

    @AfterAll
    static void bajar() {
        STUB_WS.disposeNow();
    }

    @Autowired
    RateLimiterEnMemoria limiter;

    @LocalServerPort
    int puertoApi;

    @LocalManagementPort
    int puertoGestion;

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

    private List<String> series(String nombre) {
        HttpResponse<String> res = get(puertoGestion, "/actuator/prometheus");
        assertThat(res.statusCode()).isEqualTo(200);
        return res.body().lines().filter(l -> !l.startsWith("#") && l.startsWith(nombre)).toList();
    }

    private double rechazos(String clase) {
        List<String> s = series("wrsensor_gateway_rate_limit_total{clase=\"" + clase + "\"}");
        assertThat(s).as("serie de la clase " + clase).hasSize(1);
        return Double.parseDouble(s.get(0).substring(s.get(0).lastIndexOf(' ') + 1));
    }

    private static Map<String, String> etiquetas(String linea) {
        Map<String, String> m = new java.util.HashMap<>();
        Matcher e = ETIQUETA.matcher(linea);
        while (e.find()) {
            m.put(e.group(1), e.group(2));
        }
        return m;
    }

    @Test
    @DisplayName("FEAT-0020 AC-001: métricas en el puerto de gestión, no en el de la API, y /actuator/env no existe")
    void ac001_puertoDeGestion() {
        assertThat(puertoGestion).isNotEqualTo(puertoApi);
        assertThat(series("jvm_memory_used_bytes")).isNotEmpty();
        assertThat(get(puertoApi, "/actuator/prometheus").body()).doesNotContain("jvm_", "# HELP");
        assertThat(get(puertoGestion, "/actuator/env").statusCode()).isEqualTo(404);
        assertThat(get(puertoGestion, "/actuator").body())
                .contains("/actuator/health", "/actuator/prometheus")
                .doesNotContain("/actuator/env", "/actuator/info", "/actuator/metrics");
    }

    @Test
    @DisplayName("FEAT-0020 BR-001: el puerto de gestión no sirve el SPA ni hace de proxy de la API")
    void br001_gestionSoloActuator() {
        org.assertj.core.api.SoftAssertions.assertSoftly(soft -> {
            for (String path : List.of("/", "/api/sensores", "/actuator/env", "/actuator/beans")) {
                soft.assertThat(get(puertoGestion, path).statusCode()).as("gestión " + path).isEqualTo(404);
            }
        });
    }

    @Test
    @DisplayName("FEAT-0020 AC-002: /actuator/prometheus por el puerto del gateway lo responde el SPA, sin métricas")
    void ac002_elGatewayNoLasEnruta() {
        HttpResponse<String> res = get(puertoApi, "/actuator/prometheus");

        assertThat(res.statusCode()).isEqualTo(200);
        assertThat(res.headers().firstValue("content-type").orElse("")).startsWith("text/html");
        assertThat(res.body()).doesNotContain("# HELP", "# TYPE", "jvm_", "wrsensor_");
    }

    @Test
    @DisplayName("FEAT-0020 AC-005: los 429 suman en su clase de límite y las otras clases quedan en 0")
    void ac005_rechazosPorClase() {
        // otros tests del mismo contexto consumen cupo y suman: se parte de cupo lleno y se mide el delta
        limiter.limpiar();
        List<String> clases = List.of("default", "login", "lectura", "ws");
        java.util.Map<String, Double> antes = clases.stream()
                .collect(java.util.stream.Collectors.toMap(c -> c, this::rechazos));
        clases.stream().filter(c -> !c.equals("lectura"))
                .forEach(c -> assertThat(antes.get(c)).as(c + " sin tráfico").isZero());

        int rechazados = 0;
        for (int i = 0; i < 5; i++) {
            if (get(puertoApi, "/api/sensores/" + UUID.randomUUID()).statusCode() == 429) {
                rechazados++;
            }
        }

        assertThat(rechazados).isEqualTo(3);
        assertThat(rechazos("lectura") - antes.get("lectura")).isEqualTo(3);
        assertThat(rechazos("default")).isZero();
        assertThat(rechazos("login")).isZero();
        assertThat(rechazos("ws")).isZero();
    }

    @Test
    @DisplayName("FEAT-0020 BR-005: una sesión WebSocket queda medida con uri /ws/..., que el tablero excluye de la latencia")
    void br005_sesionWsExcluible() throws Exception {
        String token = GatewayTestTokens.vigente("VIEWER");
        for (String path : List.of("/ws/alertas", "/ws/sensores/" + UUID.randomUUID())) {
            new ReactorNettyWebSocketClient()
                    .execute(URI.create("ws://127.0.0.1:" + puertoApi + path + "?token=" + token),
                            sesion -> reactor.core.publisher.Mono.delay(Duration.ofMillis(1200))
                                    .then(sesion.close()))
                    .block(Duration.ofSeconds(10));
        }
        List<String> largas = List.of();
        for (int i = 0; i < 50 && largas.size() < 2; i++) {
            Thread.sleep(100);
            // series cuya duración acumulada supera 1 s: solo pueden ser las sesiones WebSocket
            largas = series("http_server_requests_seconds_sum").stream()
                    .filter(l -> Double.parseDouble(l.substring(l.lastIndexOf(' ') + 1)) >= 1.0)
                    .map(l -> etiquetas(l).get("uri")).toList();
        }

        assertThat(largas).hasSize(2).allSatisfy(uri -> assertThat(uri).matches("/ws/.*|/actuator.*"));
    }

    @Test
    @DisplayName("FEAT-0020 AC-006: con rutas que llevan UUID ninguna etiqueta contiene un UUID ni una IP")
    void ac006_etiquetas() {
        get(puertoApi, "/api/sensores/" + UUID.randomUUID());
        get(puertoApi, "/api/sensores/" + UUID.randomUUID() + "/lecturas");
        get(puertoApi, "/api/no-declarada/" + UUID.randomUUID());
        get(puertoApi, "/sensores/" + UUID.randomUUID());

        assertThat(series("")).isNotEmpty().allSatisfy(linea -> etiquetas(linea).forEach((clave, valor) -> {
            assertThat(valor).as(linea).doesNotContainPattern(UUID_RE);
            if (!linea.startsWith("jvm_info")) { // version="25.0.5.1+2-LTS" no es una IP
                assertThat(valor).as(linea).doesNotContainPattern(IP_RE);
            }
            if (linea.startsWith("wrsensor_")) {
                assertThat(clave).isEqualTo("clase");
                assertThat(valor).isIn("default", "login", "lectura", "ws");
            }
        }));
    }
}
