package com.wrsensor.ingestion.infrastructure.metrics;

import com.wrsensor.ingestion.domain.Calidad;
import com.wrsensor.ingestion.domain.RechazoLecturaException;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import org.springframework.stereotype.Component;
import reactor.core.publisher.Mono;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Set;

/**
 * Métricas del camino de ingesta (FEAT-0020 BR-002/BR-003). Todas las etiquetas salen de
 * conjuntos cerrados (BR-006).
 */
@Component
public class MetricasIngesta {

    private static final String PERSISTIDA = "persistida";
    private static final String DUPLICADA = "duplicada";
    private static final String ERROR_SENSOR = "error_sensor";
    private static final String RECHAZADA = "rechazada";
    private static final String SIN_MOTIVO = "ninguno";
    private static final String MOTIVO_OTRO = "OTRO";

    private static final Set<String> MOTIVOS = Set.of(
            RechazoLecturaException.PAYLOAD_INVALID,
            RechazoLecturaException.SENSOR_UNKNOWN,
            RechazoLecturaException.SENSOR_INACTIVE,
            RechazoLecturaException.TIMESTAMP_OUT_OF_WINDOW,
            RechazoLecturaException.INFRA_ERROR,
            RechazoLecturaException.SCHEMA_UNSUPPORTED,
            RechazoLecturaException.REGISTRY_UNAVAILABLE);

    private final MeterRegistry registro;
    private final Clock reloj;
    private final Counter relojDesfasado;
    private final Timer transaccion;

    public MetricasIngesta(MeterRegistry registro, Clock reloj) {
        this.registro = registro;
        this.reloj = reloj;
        this.relojDesfasado = Counter.builder("wrsensor.lectura.reloj.desfasado")
                .description("Lecturas con timestamp posterior al commit (no entran en la latencia)")
                .register(registro);
        this.transaccion = Timer.builder("wrsensor.persistencia.transaccion")
                .description("Duración de la transacción de ingesta, incluida la espera del pool")
                .register(registro);
    }

    /** Deja en 0 las series de una partición asignada: "sin rechazos" no es "sin datos". */
    public void registrarParticion(int particion) {
        contador(PERSISTIDA, SIN_MOTIVO, particion);
        contador(DUPLICADA, SIN_MOTIVO, particion);
        contador(ERROR_SENSOR, SIN_MOTIVO, particion);
        MOTIVOS.forEach(motivo -> contador(RECHAZADA, motivo, particion));
        contador(RECHAZADA, MOTIVO_OTRO, particion);
        latencia(particion);
    }

    /** Entrega procesada tras el commit. Duplicada gana sobre error de sensor. */
    public void procesada(int particion, Instant timestamp, boolean duplicada, Calidad calidad) {
        String resultado = duplicada ? DUPLICADA
                : calidad == Calidad.ERROR_SENSOR ? ERROR_SENSOR : PERSISTIDA;
        contador(resultado, SIN_MOTIVO, particion).increment();
        if (duplicada) {
            return;
        }
        Duration demora = Duration.between(timestamp, reloj.instant());
        if (demora.isNegative()) {
            relojDesfasado.increment();
        } else {
            latencia(particion).record(demora);
        }
    }

    /** Entrega enviada a la DLQ. */
    public void rechazada(int particion, String motivo) {
        contador(RECHAZADA, MOTIVOS.contains(motivo) ? motivo : MOTIVO_OTRO, particion).increment();
    }

    /** Mide cada suscripción de la transacción, termine bien, mal o cancelada. */
    public <T> Mono<T> medirTransaccion(Mono<T> operacion) {
        return Mono.defer(() -> {
            Timer.Sample muestra = Timer.start(registro);
            return operacion
                    .doOnTerminate(() -> muestra.stop(transaccion))
                    .doOnCancel(() -> muestra.stop(transaccion));
        });
    }

    private Counter contador(String resultado, String motivo, int particion) {
        return Counter.builder("wrsensor.lecturas")
                .description("Entregas procesadas por resultado")
                .tag("resultado", resultado)
                .tag("motivo", motivo)
                .tag("particion", Integer.toString(particion))
                .register(registro);
    }

    private Timer latencia(int particion) {
        return Timer.builder("wrsensor.lectura.latencia")
                .description("Desde el timestamp del evento hasta el commit")
                .tag("particion", Integer.toString(particion))
                .register(registro);
    }
}
