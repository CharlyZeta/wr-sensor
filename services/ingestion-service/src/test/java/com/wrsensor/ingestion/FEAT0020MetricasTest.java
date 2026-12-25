package com.wrsensor.ingestion;

import com.wrsensor.ingestion.domain.Calidad;
import com.wrsensor.ingestion.domain.CircuitoResiliencia;
import com.wrsensor.ingestion.domain.RechazoLecturaException;
import com.wrsensor.ingestion.infrastructure.adapter.out.registry.CacheConfigSensores;
import com.wrsensor.ingestion.infrastructure.metrics.MetricasIngesta;
import com.wrsensor.ingestion.infrastructure.metrics.MetricasOutbox;
import com.wrsensor.ingestion.infrastructure.metrics.MetricasResiliencia;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import io.r2dbc.spi.Row;
import io.r2dbc.spi.RowMetadata;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.r2dbc.core.DatabaseClient;
import org.springframework.r2dbc.core.RowsFetchSpec;
import reactor.core.publisher.Flux;
import reactor.core.publisher.Mono;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.BiFunction;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/** Unit tests FEAT-0020 de las clases de métricas, con un registro en memoria. */
class FEAT0020MetricasTest {

    private static final Instant AHORA = Instant.parse("2026-12-25T12:00:00Z");
    private static final List<String> MOTIVOS = List.of(
            RechazoLecturaException.PAYLOAD_INVALID, RechazoLecturaException.SENSOR_UNKNOWN,
            RechazoLecturaException.SENSOR_INACTIVE, RechazoLecturaException.TIMESTAMP_OUT_OF_WINDOW,
            RechazoLecturaException.INFRA_ERROR, RechazoLecturaException.SCHEMA_UNSUPPORTED,
            RechazoLecturaException.REGISTRY_UNAVAILABLE);

    private final SimpleMeterRegistry registro = new SimpleMeterRegistry();
    private final MetricasIngesta metricas =
            new MetricasIngesta(registro, Clock.fixed(AHORA, ZoneOffset.UTC));

    private double lecturas(String resultado, String motivo) {
        return registro.get("wrsensor.lecturas")
                .tags("resultado", resultado, "motivo", motivo, "particion", "0").counter().count();
    }

    private double total() {
        return registro.find("wrsensor.lecturas").counters().stream().mapToDouble(c -> c.count()).sum();
    }

    private long muestrasLatencia() {
        return registro.find("wrsensor.lectura.latencia").timers().stream().mapToLong(t -> t.count()).sum();
    }

    private double desfasadas() {
        return registro.get("wrsensor.lectura.reloj.desfasado").counter().count();
    }

    @Test
    @DisplayName("FEAT-0020 BR-002: cada entrega suma en un solo resultado (duplicada gana sobre error_sensor) y los rechazos llevan su motivo")
    void br002_unResultadoPorEntrega() {
        metricas.registrarParticion(0);

        metricas.procesada(0, AHORA.minusMillis(10), false, Calidad.OK);
        assertThat(lecturas("persistida", "ninguno")).isEqualTo(1);
        metricas.procesada(0, AHORA.minusMillis(10), false, Calidad.ERROR_SENSOR);
        assertThat(lecturas("error_sensor", "ninguno")).isEqualTo(1);
        metricas.procesada(0, AHORA.minusMillis(10), true, Calidad.ERROR_SENSOR);
        assertThat(lecturas("duplicada", "ninguno")).isEqualTo(1);
        assertThat(lecturas("error_sensor", "ninguno")).isEqualTo(1);
        for (String motivo : MOTIVOS) {
            metricas.rechazada(0, motivo);
            assertThat(lecturas("rechazada", motivo)).as(motivo).isEqualTo(1);
        }
        assertThat(total()).isEqualTo(3 + MOTIVOS.size());
    }

    @Test
    @DisplayName("FEAT-0020 BR-002: las series de una partición existen en 0 al registrarla (todos los resultados y motivos)")
    void br002_seriesEnCero() {
        metricas.registrarParticion(0);

        for (String resultado : List.of("persistida", "duplicada", "error_sensor")) {
            assertThat(lecturas(resultado, "ninguno")).isZero();
        }
        MOTIVOS.forEach(motivo -> assertThat(lecturas("rechazada", motivo)).as(motivo).isZero());
        assertThat(lecturas("rechazada", "OTRO")).isZero();
        assertThat(registro.get("wrsensor.lectura.latencia").tag("particion", "0").timer().count()).isZero();
        assertThat(desfasadas()).isZero();
    }

    @Test
    @DisplayName("FEAT-0020 BR-006: un motivo fuera del conjunto conocido no crea una etiqueta nueva, cae en OTRO")
    void br006_motivoDesconocido() {
        metricas.rechazada(0, "sensor 00000000-0000-4000-8000-000000000001 roto");

        assertThat(lecturas("rechazada", "OTRO")).isEqualTo(1);
        assertThat(registro.find("wrsensor.lecturas").counters())
                .allSatisfy(c -> assertThat(c.getId().getTag("motivo")).isEqualTo("OTRO"));
    }

    @Test
    @DisplayName("FEAT-0020 BR-003: la latencia va del timestamp al commit y no incluye duplicadas ni rechazadas")
    void br003_latenciaSoloPrimeraVez() {
        metricas.procesada(0, AHORA.minusMillis(1500), false, Calidad.OK);
        metricas.procesada(0, AHORA.minusMillis(500), false, Calidad.ERROR_SENSOR);
        metricas.procesada(0, AHORA.minusSeconds(200), true, Calidad.OK);
        metricas.rechazada(0, RechazoLecturaException.PAYLOAD_INVALID);

        var timer = registro.get("wrsensor.lectura.latencia").tag("particion", "0").timer();
        assertThat(timer.count()).isEqualTo(2);
        assertThat(timer.totalTime(TimeUnit.MILLISECONDS)).isEqualTo(2000);
    }

    @Test
    @DisplayName("FEAT-0020 BR-003: la transacción se mide por suscripción, termine bien o mal")
    void br003_transaccion() {
        var timer = registro.get("wrsensor.persistencia.transaccion").timer();
        Mono<String> ok = metricas.medirTransaccion(Mono.just("ok"));
        assertThat(timer.count()).as("armar el Mono no mide").isZero();

        assertThat(ok.block()).isEqualTo("ok");
        assertThatThrownBy(() -> metricas.medirTransaccion(Mono.error(new IllegalStateException("x"))).block())
                .isInstanceOf(IllegalStateException.class);
        assertThat(timer.count()).isEqualTo(2);
    }

    @Test
    @DisplayName("FEAT-0020 AF-03: timestamp posterior al commit no entra en el histograma y suma en el contador aparte")
    void af03_relojDesfasado() {
        metricas.procesada(0, AHORA.plusSeconds(3), false, Calidad.OK);

        assertThat(muestrasLatencia()).isZero();
        assertThat(desfasadas()).isEqualTo(1);
        assertThat(lecturas("persistida", "ninguno")).as("la lectura igual se cuenta").isEqualTo(1);
    }

    @Test
    @DisplayName("FEAT-0020 BR-004: estado del circuito (1 solo en el actual) y uso de la caché")
    void br004_circuitoYCache() {
        CircuitoResiliencia circuito = new CircuitoResiliencia(1, Duration.ofSeconds(30), 2);
        CacheConfigSensores cache = new CacheConfigSensores();
        new MetricasResiliencia(registro, circuito, cache);

        assertThat(estados()).containsExactlyInAnyOrderEntriesOf(Map.of("cerrado", 1.0, "abierto", 0.0, "semiabierto", 0.0));
        circuito.registrarFallo(AHORA);
        assertThat(estados()).containsExactlyInAnyOrderEntriesOf(Map.of("cerrado", 0.0, "abierto", 1.0, "semiabierto", 0.0));
        circuito.permitir(AHORA.plusSeconds(31));
        assertThat(estados()).containsExactlyInAnyOrderEntriesOf(Map.of("cerrado", 0.0, "abierto", 0.0, "semiabierto", 1.0));

        cache.contabilizarAcierto();
        cache.contabilizarAcierto();
        cache.contabilizarRefresco();
        assertThat(cache("acierto")).isEqualTo(2);
        assertThat(cache("refresco")).isEqualTo(1);
        assertThat(cache("vencida")).isZero();
    }

    private Map<String, Double> estados() {
        return registro.find("wrsensor.circuito.estado").gauges().stream().collect(
                java.util.stream.Collectors.toMap(g -> g.getId().getTag("estado"), g -> g.value()));
    }

    private double cache(String resultado) {
        return registro.get("wrsensor.cache.sensores").tag("resultado", resultado).functionCounter().count();
    }

    // ===== outbox =====

    private static Row fila(String estado, long filas, double antiguedad) {
        Row row = mock(Row.class);
        when(row.get("estado", String.class)).thenReturn(estado);
        when(row.get("filas", Long.class)).thenReturn(filas);
        when(row.get("antiguedad", Double.class)).thenReturn(antiguedad);
        return row;
    }

    /** Base simulada: responde {@code filas} por el mapper real, o falla mientras {@code caida}. */
    @SuppressWarnings({"unchecked", "rawtypes"})
    private static DatabaseClient base(AtomicBoolean caida, List<Row> filas) {
        DatabaseClient db = mock(DatabaseClient.class);
        DatabaseClient.GenericExecuteSpec consulta = mock(DatabaseClient.GenericExecuteSpec.class);
        when(db.sql(anyString())).thenReturn(consulta);
        when(consulta.map(any(BiFunction.class))).thenAnswer(inv -> {
            BiFunction<Row, RowMetadata, Object> mapper = inv.getArgument(0);
            RowsFetchSpec resultado = mock(RowsFetchSpec.class);
            when(resultado.all()).thenReturn(Flux.defer(() -> caida.get()
                    ? Flux.error(new IllegalStateException("base caida"))
                    : Flux.fromIterable(filas).map(f -> mapper.apply(f, null))));
            return resultado;
        });
        return db;
    }

    private double outboxFilas(String estado) {
        return registro.get("wrsensor.outbox.filas").tag("estado", estado).gauge().value();
    }

    private double outboxAntiguedad() {
        return registro.get("wrsensor.outbox.antiguedad").gauge().value();
    }

    @Test
    @DisplayName("FEAT-0020 BR-004: filas del outbox por estado y antigüedad de la más vieja pendiente o enviando")
    void br004_outbox() {
        List<Row> filas = new ArrayList<>(List.of(fila("PENDIENTE", 4, 12.5), fila("FALLIDO", 2, 9999)));
        MetricasOutbox outbox = new MetricasOutbox(base(new AtomicBoolean(), filas), registro, 15000);

        outbox.muestrear().block();

        assertThat(outboxFilas("pendiente")).isEqualTo(4);
        assertThat(outboxFilas("enviando")).isZero();
        assertThat(outboxFilas("fallido")).isEqualTo(2);
        assertThat(outboxAntiguedad()).isEqualTo(12.5);

        filas.clear();
        outbox.muestrear().block();
        assertThat(outboxFilas("pendiente")).isZero();
        assertThat(outboxAntiguedad()).isZero();
    }

    @Test
    @DisplayName("FEAT-0020 AF-02: si falla la consulta las métricas del outbox pasan a NaN (no repiten el valor) y luego recuperan")
    void af02_outboxSinDato() {
        AtomicBoolean caida = new AtomicBoolean();
        MetricasOutbox outbox = new MetricasOutbox(
                base(caida, List.of(fila("PENDIENTE", 3, 8))), registro, 15000);
        outbox.muestrear().block();
        assertThat(outboxFilas("pendiente")).isEqualTo(3);

        caida.set(true);
        outbox.muestrear().block(); // no propaga el error: la ingesta sigue
        for (String estado : List.of("pendiente", "enviando", "fallido")) {
            assertThat(outboxFilas(estado)).as(estado).isNaN();
        }
        assertThat(outboxAntiguedad()).isNaN();

        caida.set(false);
        outbox.muestrear().block();
        assertThat(outboxFilas("pendiente")).isEqualTo(3);
        assertThat(outboxAntiguedad()).isEqualTo(8);
    }
}
