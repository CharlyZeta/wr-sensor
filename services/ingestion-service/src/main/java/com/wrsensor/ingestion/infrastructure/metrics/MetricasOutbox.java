package com.wrsensor.ingestion.infrastructure.metrics;

import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import jakarta.annotation.PreDestroy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.r2dbc.core.DatabaseClient;
import org.springframework.stereotype.Component;
import reactor.core.Disposable;
import reactor.core.Disposables;
import reactor.core.publisher.Flux;
import reactor.core.publisher.Mono;

import java.time.Duration;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Filas y antigüedad del outbox (FEAT-0020 BR-004), muestreadas con una consulta periódica y
 * reactiva. Si la consulta falla, las métricas pasan a {@code NaN} (AF-02).
 */
@Component
public class MetricasOutbox {

    private static final Logger log = LoggerFactory.getLogger(MetricasOutbox.class);

    private static final String CONSULTA = """
            SELECT estado, count(*) AS filas,
                   EXTRACT(EPOCH FROM now() - min(creado_en))::double precision AS antiguedad
            FROM outbox_alerta
            WHERE estado IN ('PENDIENTE', 'ENVIANDO', 'FALLIDO')
            GROUP BY estado
            """;

    private static final List<String> ESTADOS = List.of("PENDIENTE", "ENVIANDO", "FALLIDO");
    private static final Duration ESPERA_MINIMA = Duration.ofSeconds(5);

    private record Grupo(String estado, long filas, double antiguedad) {}

    private final DatabaseClient db;
    private final Duration intervalo;
    private final Map<String, Double> filas = new ConcurrentHashMap<>();
    private volatile double antiguedad = Double.NaN;
    private volatile boolean fallando = false;
    private final Disposable.Swap muestreo = Disposables.swap();

    public MetricasOutbox(DatabaseClient db, MeterRegistry registro,
                          @Value("${ingestion.metricas.outbox-intervalo-ms:15000}") long intervaloMs) {
        this.db = db;
        this.intervalo = Duration.ofMillis(intervaloMs);
        for (String estado : ESTADOS) {
            filas.put(estado, Double.NaN);
            Gauge.builder("wrsensor.outbox.filas", filas, f -> f.get(estado))
                    .description("Filas del outbox por estado")
                    .tag("estado", estado.toLowerCase(Locale.ROOT))
                    .strongReference(true)
                    .register(registro);
        }
        Gauge.builder("wrsensor.outbox.antiguedad", this, m -> m.antiguedad)
                .description("Antigüedad de la fila más vieja sin enviar (pendiente o enviando)")
                .baseUnit("seconds")
                .register(registro);
    }

    /** Recién con la aplicación lista: antes la tabla puede no existir. */
    @EventListener(ApplicationReadyEvent.class)
    void iniciar() {
        muestreo.update(Flux.interval(Duration.ZERO, intervalo)
                .onBackpressureDrop()
                .concatMap(tick -> muestrear())
                .subscribe());
    }

    @PreDestroy
    void detener() {
        muestreo.dispose();
    }

    /** Una muestra; nunca falla. Una consulta colgada cuenta como fallo. */
    public Mono<Void> muestrear() {
        Duration espera = intervalo.compareTo(ESPERA_MINIMA) > 0 ? intervalo : ESPERA_MINIMA;
        return db.sql(CONSULTA)
                .map((row, meta) -> new Grupo(
                        row.get("estado", String.class),
                        row.get("filas", Long.class),
                        row.get("antiguedad", Double.class)))
                .all()
                .collectList()
                .timeout(espera)
                .doOnNext(this::publicar)
                .doOnError(this::sinDato)
                .onErrorResume(err -> Mono.empty())
                .then();
    }

    private void publicar(List<Grupo> grupos) {
        ESTADOS.forEach(estado -> filas.put(estado, grupos.stream()
                .filter(g -> g.estado().equals(estado))
                .mapToDouble(Grupo::filas)
                .sum()));
        // FALLIDO no cuenta: ya agotó sus reintentos y crecería para siempre
        antiguedad = grupos.stream()
                .filter(g -> !g.estado().equals("FALLIDO"))
                .mapToDouble(Grupo::antiguedad)
                .reduce(0, Math::max);
        fallando = false;
    }

    private void sinDato(Throwable err) {
        ESTADOS.forEach(estado -> filas.put(estado, Double.NaN));
        antiguedad = Double.NaN;
        if (!fallando) {
            log.warn("[ingestion] no se pudo muestrear el outbox: {}", err.toString());
        }
        fallando = true;
    }
}
