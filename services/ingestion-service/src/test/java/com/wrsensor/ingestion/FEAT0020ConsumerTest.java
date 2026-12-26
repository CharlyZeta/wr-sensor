package com.wrsensor.ingestion;

import com.wrsensor.ingestion.application.service.IngestorLecturas;
import com.wrsensor.ingestion.application.service.RegistroEsquema;
import com.wrsensor.ingestion.domain.Calidad;
import com.wrsensor.ingestion.domain.Severidad;
import com.wrsensor.ingestion.infrastructure.adapter.in.messaging.LecturasRabbitConsumer;
import com.wrsensor.ingestion.infrastructure.config.IngestionProperties;
import com.wrsensor.ingestion.infrastructure.metrics.MetricasIngesta;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.stubbing.Answer;
import reactor.core.publisher.Flux;
import reactor.core.publisher.Mono;
import reactor.rabbitmq.AcknowledgableDelivery;
import reactor.rabbitmq.Receiver;
import reactor.rabbitmq.Sender;

import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** Unit test FEAT-0020 BR-002: qué cuenta el consumer según el destino de cada entrega (sin broker). */
class FEAT0020ConsumerTest {

    private final SimpleMeterRegistry registro = new SimpleMeterRegistry();
    private final Sender sender = mock(Sender.class, (Answer<Object>) inv ->
            Mono.class.isAssignableFrom(inv.getMethod().getReturnType()) ? Mono.empty() : null);
    private final IngestorLecturas ingestor = mock(IngestorLecturas.class);

    private AcknowledgableDelivery consumir(String cuerpo) {
        AcknowledgableDelivery entrega = mock(AcknowledgableDelivery.class);
        when(entrega.getBody()).thenReturn(cuerpo.getBytes(StandardCharsets.UTF_8));
        Receiver receiver = mock(Receiver.class);
        when(receiver.consumeManualAck(anyString(), any())).thenReturn(Flux.just(entrega));
        IngestionProperties props = new IngestionProperties(300, null,
                new IngestionProperties.Lecturas("sensor.lecturas", "dlq", "dlx"), null, null, null, null,
                new IngestionProperties.Particiones(1, null, "part", "q{i}"),
                new IngestionProperties.Schema(null, null));
        new LecturasRabbitConsumer(sender, receiver, ingestor, new RegistroEsquema(props.schema()), props,
                new MetricasIngesta(registro, Clock.systemUTC())).iniciar();
        return entrega;
    }

    private double total(String resultado) {
        return registro.find("wrsensor.lecturas").tag("resultado", resultado).counters().stream()
                .mapToDouble(c -> c.count()).sum();
    }

    @Test
    @DisplayName("FEAT-0020 BR-002: un rechazo que llega a la DLQ suma 1 con su motivo")
    void br002_rechazoEnviado() {
        AcknowledgableDelivery entrega = consumir("no es json");

        assertThat(registro.get("wrsensor.lecturas").tags("resultado", "rechazada",
                "motivo", "PAYLOAD_INVALID", "particion", "0").counter().count()).isEqualTo(1);
        assertThat(total("rechazada")).isEqualTo(1);
        verify(entrega).ack();
    }

    @Test
    @DisplayName("FEAT-0020 BR-002: un rechazo cuyo envío a la DLQ falla no cuenta (ni se ackea)")
    void br002_dlqCaidaNoCuenta() {
        when(sender.send(any())).thenReturn(Mono.error(new IllegalStateException("broker caido")));

        AcknowledgableDelivery entrega = consumir("no es json");

        assertThat(total("rechazada")).isZero();
        verify(entrega, never()).ack();
    }

    @Test
    @DisplayName("FEAT-0020 BR-002: una entrega persistida suma 1 en su partición")
    void br002_persistida() {
        UUID id = UUID.randomUUID();
        when(ingestor.procesar(any())).thenReturn(Mono.just(
                new IngestorLecturas.Resultado(id, Severidad.NORMAL, Calidad.OK, false, false)));

        consumir("{\"sensorId\":\"" + id + "\",\"timestamp\":\"" + Instant.now()
                + "\",\"valor\":5,\"unidadMedida\":\"METROS\"}");

        assertThat(total("persistida")).isEqualTo(1);
        assertThat(total("rechazada")).isZero();
    }
}
