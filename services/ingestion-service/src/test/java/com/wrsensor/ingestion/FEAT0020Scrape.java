package com.wrsensor.ingestion;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Lectura de `/actuator/prometheus` tal como la ve Prometheus (FEAT-0020). */
record FEAT0020Scrape(List<Muestra> muestras) {

    record Muestra(String nombre, Map<String, String> etiquetas, double valor) {}

    private static final HttpClient HTTP = HttpClient.newHttpClient();
    private static final Pattern LINEA = Pattern.compile("^([a-zA-Z_:][\\w:]*)(?:\\{(.*)})?\\s+(\\S+)$");
    private static final Pattern ETIQUETA = Pattern.compile("(\\w+)=\"((?:[^\"\\\\]|\\\\.)*)\"");

    static HttpResponse<String> get(int puerto, String path) {
        try {
            return HTTP.send(HttpRequest.newBuilder(URI.create("http://localhost:" + puerto + path)).build(),
                    HttpResponse.BodyHandlers.ofString());
        } catch (IOException e) {
            throw new IllegalStateException(e);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(e);
        }
    }

    static FEAT0020Scrape de(int puerto) {
        HttpResponse<String> res = get(puerto, "/actuator/prometheus");
        if (res.statusCode() != 200) {
            throw new AssertionError("/actuator/prometheus respondió " + res.statusCode());
        }
        List<Muestra> muestras = new ArrayList<>();
        res.body().lines().filter(l -> !l.startsWith("#")).forEach(l -> {
            Matcher m = LINEA.matcher(l);
            if (!m.matches()) {
                return;
            }
            Map<String, String> etiquetas = new LinkedHashMap<>();
            if (m.group(2) != null) {
                Matcher e = ETIQUETA.matcher(m.group(2));
                while (e.find()) {
                    etiquetas.put(e.group(1), e.group(2));
                }
            }
            String v = m.group(3);
            muestras.add(new Muestra(m.group(1), etiquetas,
                    v.equals("+Inf") ? Double.POSITIVE_INFINITY : Double.parseDouble(v)));
        });
        return new FEAT0020Scrape(muestras);
    }

    List<Muestra> series(String nombre) {
        return muestras.stream().filter(s -> s.nombre().equals(nombre)).toList();
    }

    /** Suma de las series de {@code nombre} que tienen todas las etiquetas dadas (pares clave, valor). */
    double suma(String nombre, String... pares) {
        return series(nombre).stream().filter(s -> {
            for (int i = 0; i < pares.length; i += 2) {
                if (!pares[i + 1].equals(s.etiquetas().get(pares[i]))) {
                    return false;
                }
            }
            return true;
        }).mapToDouble(Muestra::valor).sum();
    }
}
