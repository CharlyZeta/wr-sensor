# WR-Sensor en 90 segundos

![Circuito de datos y observabilidad de WR-Sensor](assets/circuito-datos.gif)

*Si la animación no carga, mirá el poster: [`assets/circuito-datos.png`](assets/circuito-datos.png).*

---

## Para quien no programa

Un sensor mide cuánto sube el río. Ese dato viaja por el sistema, se guarda y —si el agua cruzó un
umbral que importa— llega al panel de la persona que está mirando la cuenca.

Lo que hace que esto no sea un juguete son cinco decisiones que no se ven en la animación:

1. **No duplica alertas.** Si el río sube y baja un centímetro todo el día, el operador no recibe
   300 mensajes: recibe uno cuando el estado cambia de verdad (con una ventana de tiempo, no con un
   umbral suelto).
2. **No pierde datos.** Lo que se guarda en la base y el aviso de alerta se anotan juntos: si el
   sistema se cae en el medio, al volver retoma exactamente donde quedó, sin inventar ni olvidar.
3. **Sobrevive a un corte del mensajero.** Si el servicio que reparte los mensajes falla, la ingesta
   reintenta con espera creciente y guarda lo que no pudo entregar para reintentarlo después.
4. **No miente con el estado.** Cada servicio expone si está sano; el semáforo del repo (CI) corre
   los 554 tests en cada cambio, y los que necesitan base de datos y cola reales también.
5. **Se puede auditar.** Cada funcionalidad tiene su contrato escrito antes del código y su registro
   de ejecución con los comandos y resultados reales.

## Las 5 etapas de la animación

| # | Qué se ve | En palabras simples |
|---|---|---|
| 1 | `data-simulator` → `sensor.lecturas` | El río "se mide": se publica una lectura con sensor, hora y altura. |
| 2 | `sensor.lecturas` → `ingestion-service` | La lectura entra al sistema y queda ordenada por sensor, así no se pisan dos datos del mismo río. |
| 3 | `ingestion-service` → `TimescaleDB` + `outbox_alerta` | Se guarda la lectura, se decide su gravedad y se anota el aviso en la misma operación. |
| 4 | `sensor.alertas` → `alerting-service` | Solo si hubo un cambio real de estado se arma una alerta (histéresis, no umbral). |
| 5 | `alerting-service` → `api-gateway`/SPA | La alerta y el histórico llegan al panel del operador: mapa, serie de 24 h y feed en vivo. |

La franja **OBSERVABILITY** de abajo es la parte que un revisor técnico busca primero: salud por
servicio, identificador de correlación de punta a punta y contadores de la cola de salida y de la
cola de descartes.

---

## Para quien programa

### Una lectura, paso por paso

```mermaid
sequenceDiagram
    autonumber
    participant S as data-simulator
    participant Q as RabbitMQ<br/>sensor.lecturas
    participant I as ingestion-service
    participant D as TimescaleDB
    participant A as alerting-service
    participant G as api-gateway + SPA

    S->>Q: publish lectura.sensorId {schemaVersion, eventId, sequence, valor, calidad}
    Q->>I: entrega por partición (x-consistent-hash, afinidad sensorId)
    I->>I: valida rango físico · dedupe por clave natural · calcula severidad
    I->>D: INSERT lectura + outbox_alerta (misma transacción)
    I-->>Q: publica evento de cambio en sensor.alertas (vía outbox)
    Q->>A: consume sensor.alertas
    A->>A: histéresis: subida inmediata, bajada confirmada por ventana
    A-->>G: push por WebSocket /ws/alertas (autenticado)
    G->>G: mapa, detalle en vivo y feed de alertas
```

### Mapa técnico

| Etapa | Módulo | Contrato | Dónde mirar |
|---|---|---|---|
| 1 | `data-simulator` | `FEAT-0010` | `services/data-simulator/.../SimuladorService.java`, `ValorSintetico.java` |
| 2 | `ingestion-service` (consumo) | `FEAT-0011`, `FIX-0005` | `.../LecturasRabbitConsumer.java` (`x-consistent-hash`, `queue.sensor.lecturas.pN`) |
| 3 | `ingestion-service` (persistencia) | `FIX-0003`, `FIX-0004`, `FIX-0006` | `.../R2dbcIngestaTransaccionalAdapter.java`, `.../OutboxAlertaPoller.java` |
| 4 | `alerting-service` | `FEAT-0012` | `services/alerting-service/.../GestorAlertas.java` |
| 5 | `api-gateway` + `web/` | `FEAT-0007`, `FEAT-0008`, `FEAT-0009`, `FEAT-0014`, `FEAT-0015` | `.../TablaRutas.java`, `web/src/features/` |
| — | consulta | `FEAT-0013`, `FEAT-0008` | `services/query-api/.../QueryService.java` |

Cada fila tiene tests trazables al criterio del contrato (`BR-XXX`, `AC-XXX`, `AF-XX` en el nombre
del test) y su registro en `.sdd/runs/`.

### Observabilidad: qué mirar y dónde

| Señal | Dónde | Qué te dice |
|---|---|---|
| Salud | `GET /actuator/health` en cada servicio | liveness/readiness, sin adivinar |
| Correlación | header `X-Correlation-Id` (gateway → servicios) | una request, una traza de punta a punta |
| Cola de salida | tabla `outbox_alerta` (`estado`, `intentos`, `ultimo_error`) | alertas pendientes, reintentos y fallos con causa |
| Descartes | `queue.sensor.lecturas.dlq` + logs `[ingestion] lectura rechazada motivo=…` | qué se rechazó y por qué (nunca se descarta en silencio) |
| Circuito de config | `GET /api/ingestion/resiliencia` | breaker + cache TTL del lookup al registry (`FIX-0007`) |
| CI | Actions → [`.github/workflows/maven-build.yml`](../.github/workflows/maven-build.yml) | matriz de 6 servicios × (unit + integración) |
| Auditoría | `.sdd/runs/` y `contracts/` | qué se decidió, cuándo y con qué evidencia |

### Verlo correr en tu máquina

```bash
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --build          # 6 servicios, Postgres/TimescaleDB y RabbitMQ
open http://localhost:8084            # panel del operador (servido por el gateway)
```

Inyectar una anomalía y mirar el circuito completo:

```bash
# el simulador y el estado de ingestion solo se exponen con docker-compose.dev.yml
curl -X POST http://localhost:8081/api/simulador/iniciar
# cada llamada altera las lecturas por 10 s y se publica una cada 30 s: por eso se repite
for i in 1 2 3 4; do curl -X POST http://localhost:8081/api/simulador/PARANA-RECONQUISTA/anomalia; sleep 9; done
# la lectura supera el rango normal → evento en sensor.alertas → WS → feed de alertas del panel
curl -s http://localhost:8090/api/ingestion/resiliencia | jq
```

Detalle de credenciales dev, comandos y troubleshooting: [`RUNBOOK.md`](RUNBOOK.md) §1–§3.

### Regenerar la animación

```bash
python tools/demo/render_circuito.py
# docs/assets/circuito-datos.gif  (74 frames, ~215 KB)
# docs/assets/circuito-datos.png  (poster)
```

El guion de la animación es una lista de 5 etapas en el propio script: si cambia el circuito, se
cambia ahí y se vuelve a renderizar.
