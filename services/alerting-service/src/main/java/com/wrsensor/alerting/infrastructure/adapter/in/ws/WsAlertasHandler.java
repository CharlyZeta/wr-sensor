package com.wrsensor.alerting.infrastructure.adapter.in.ws;

import com.wrsensor.alerting.infrastructure.adapter.out.ws.BroadcastNotificador;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import org.springframework.stereotype.Component;
import org.springframework.web.reactive.socket.WebSocketHandler;
import org.springframework.web.reactive.socket.WebSocketSession;
import reactor.core.publisher.Mono;

import java.util.concurrent.atomic.AtomicInteger;

/** Endpoint WS `/ws/alertas` (FEAT-0012 AC-007): retransmite el bus de alertas. */
@Component
public class WsAlertasHandler implements WebSocketHandler {

    private final BroadcastNotificador broadcaster;

    /** FEAT-0020 BR-005: sesiones abiertas en este momento. */
    private final AtomicInteger sesiones = new AtomicInteger();

    public WsAlertasHandler(BroadcastNotificador broadcaster, MeterRegistry registro) {
        this.broadcaster = broadcaster;
        Gauge.builder("wrsensor.ws.sesiones", sesiones, AtomicInteger::get)
                .description("Sesiones WebSocket abiertas")
                .register(registro);
    }

    @Override
    public Mono<Void> handle(WebSocketSession session) {
        return session.send(broadcaster.bus().asFlux()
                .map(session::textMessage))
                .and(session.receive().then())
                .doOnSubscribe(s -> sesiones.incrementAndGet())
                .doFinally(s -> sesiones.decrementAndGet());
    }
}
