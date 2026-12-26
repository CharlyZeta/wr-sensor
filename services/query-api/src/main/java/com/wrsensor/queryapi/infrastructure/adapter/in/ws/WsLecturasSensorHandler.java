package com.wrsensor.queryapi.infrastructure.adapter.in.ws;

import com.wrsensor.queryapi.domain.QueryException;
import com.wrsensor.queryapi.infrastructure.realtime.LecturaRealtimeBus;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import org.springframework.stereotype.Component;
import org.springframework.web.reactive.socket.WebSocketHandler;
import org.springframework.web.reactive.socket.WebSocketSession;
import reactor.core.publisher.Mono;

import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;

/** WS /ws/sensores/{id} (FEAT-0013 AC-007): lecturas en tiempo real por sensor. */
@Component
public class WsLecturasSensorHandler implements WebSocketHandler {

    private final LecturaRealtimeBus bus;

    /** FEAT-0020 BR-005: sesiones abiertas en este momento. */
    private final AtomicInteger sesiones = new AtomicInteger();

    public WsLecturasSensorHandler(LecturaRealtimeBus bus, MeterRegistry registro) {
        this.bus = bus;
        Gauge.builder("wrsensor.ws.sesiones", sesiones, AtomicInteger::get)
                .description("Sesiones WebSocket abiertas")
                .register(registro);
    }

    @Override
    public Mono<Void> handle(WebSocketSession session) {
        String path = session.getHandshakeInfo().getUri().getPath();
        String last = path.substring(path.lastIndexOf('/') + 1);
        UUID sensorId;
        try {
            sensorId = UUID.fromString(last);
        } catch (IllegalArgumentException e) {
            return session.close(new org.springframework.web.reactive.socket.CloseStatus(1008, "sensor invalido"));
        }
        return session.send(bus.canal(sensorId).asFlux().map(session::textMessage))
                .and(session.receive().then())
                .doOnSubscribe(s -> sesiones.incrementAndGet())
                .doFinally(s -> sesiones.decrementAndGet());
    }
}
