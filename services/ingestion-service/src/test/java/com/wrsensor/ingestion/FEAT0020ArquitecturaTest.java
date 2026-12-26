package com.wrsensor.ingestion;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.regex.Pattern;
import java.util.stream.Stream;

import static org.assertj.core.api.Assertions.assertThat;

/** Test de arquitectura FEAT-0020 (BR-007 / AC-007) sobre los fuentes de ingestion-service. */
class FEAT0020ArquitecturaTest {

    private static final Path MAIN = Path.of("src", "main", "java");
    private static final Path BASE = MAIN.resolve("com/wrsensor/ingestion");
    private static final Pattern MEDICION = Pattern.compile(
            "io\\.micrometer|org\\.springframework\\.boot\\.(actuate|actuator|health|micrometer)");
    private static final Pattern BLOQUEO = Pattern.compile("\\.block(First|Last|Optional)?\\s*\\(");

    private static List<Path> fuentes(Path raiz) throws IOException {
        try (Stream<Path> s = Files.walk(raiz)) {
            List<Path> fuentes = s.filter(p -> p.toString().endsWith(".java")).toList();
            assertThat(fuentes).as("fuentes en " + raiz).isNotEmpty();
            return fuentes;
        }
    }

    private static boolean contiene(Path p, Pattern patron) {
        try {
            return patron.matcher(Files.readString(p)).find();
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    @Test
    @DisplayName("FEAT-0020 AC-007: domain y application no importan Micrometer ni Actuator")
    void ac007_capasSinMedicion() throws IOException {
        for (String capa : List.of("domain", "application")) {
            assertThat(fuentes(BASE.resolve(capa)).stream().filter(p -> contiene(p, MEDICION)).toList())
                    .as(capa).isEmpty();
        }
    }

    @Test
    @DisplayName("FEAT-0020 BR-007: medir no agrega llamadas bloqueantes (.block() solo en TimescaleInitializer, previo)")
    void br007_sinBlockNuevo() throws IOException {
        assertThat(fuentes(MAIN).stream().filter(p -> contiene(p, BLOQUEO))
                .map(p -> p.getFileName().toString()).toList())
                .containsExactly("TimescaleInitializer.java");
    }
}
