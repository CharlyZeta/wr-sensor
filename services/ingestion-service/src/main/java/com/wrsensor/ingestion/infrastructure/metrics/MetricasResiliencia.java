package com.wrsensor.ingestion.infrastructure.metrics;

import com.wrsensor.ingestion.domain.CircuitoResiliencia;
import com.wrsensor.ingestion.infrastructure.adapter.out.registry.CacheConfigSensores;
import io.micrometer.core.instrument.FunctionCounter;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import org.springframework.stereotype.Component;

import java.util.Locale;
import java.util.function.ToDoubleFunction;

/** Estado del circuito y uso de la caché de sensores (FEAT-0020 BR-004), leídos al consultar. */
@Component
public class MetricasResiliencia {

    public MetricasResiliencia(MeterRegistry registro, CircuitoResiliencia circuito,
                               CacheConfigSensores cache) {
        for (CircuitoResiliencia.Estado estado : CircuitoResiliencia.Estado.values()) {
            Gauge.builder("wrsensor.circuito.estado", circuito, c -> c.estado() == estado ? 1 : 0)
                    .description("1 en el estado actual del circuit breaker del registry")
                    .tag("estado", estado.name().toLowerCase(Locale.ROOT))
                    .register(registro);
        }
        usoCache(registro, cache, "acierto", CacheConfigSensores::aciertos);
        usoCache(registro, cache, "refresco", CacheConfigSensores::refrescos);
        usoCache(registro, cache, "vencida", CacheConfigSensores::vencidasUsadas);
    }

    private static void usoCache(MeterRegistry registro, CacheConfigSensores cache, String resultado,
                                 ToDoubleFunction<CacheConfigSensores> lectura) {
        FunctionCounter.builder("wrsensor.cache.sensores", cache, lectura)
                .description("Uso de la caché de config de sensores")
                .tag("resultado", resultado)
                .register(registro);
    }
}
