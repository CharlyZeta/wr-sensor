package com.wrsensor.datasimulator;

import com.wrsensor.datasimulator.application.service.SimuladorService;
import com.wrsensor.datasimulator.domain.model.SensorSimulado;
import com.wrsensor.datasimulator.infrastructure.config.SimuladorProperties;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.boot.context.properties.bind.Binder;
import org.springframework.boot.context.properties.source.ConfigurationPropertySources;
import org.springframework.boot.env.YamlPropertySourceLoader;
import org.springframework.core.env.PropertySource;
import org.springframework.core.io.ClassPathResource;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * FIX-0010 — lado simulador del contrato de ids: los sensores configurados en application.yml
 * cumplen la lista compartida {@code infra/contratos/sensores-dev.csv} (el registry la verifica
 * en FIX0010SeedSensoresIT).
 */
class FIX0010ContratoIdsTest {

    private static final Path CSV = Path.of("..", "..", "infra", "contratos", "sensores-dev.csv");

    @Test
    @DisplayName("FIX-0010 AC-005 BR-005: los sensores del simulador (codigo, id publicado, unidad) son los de la lista compartida")
    void ac005_simuladorCumpleLaListaCompartida() throws IOException {
        List<String> lineas = Files.readAllLines(CSV, StandardCharsets.UTF_8).stream()
                .map(String::trim).filter(l -> !l.isEmpty()).toList();
        assertThat(lineas.getFirst()).isEqualTo("codigo,id,unidad");
        List<String> esperados = lineas.subList(1, lineas.size());

        List<PropertySource<?>> yml = new YamlPropertySourceLoader()
                .load("application", new ClassPathResource("application.yml"));
        List<SensorSimulado> sensores = new Binder(ConfigurationPropertySources.from(yml))
                .bind("simulador", SimuladorProperties.class).get().sensores();

        List<String> publicados = sensores.stream()
                .map(s -> s.codigo() + "," + SimuladorService.idDe(s.codigo()) + "," + s.unidadMedida())
                .toList();

        assertThat(esperados).hasSize(6);
        assertThat(publicados).containsExactlyInAnyOrderElementsOf(esperados);
    }
}
