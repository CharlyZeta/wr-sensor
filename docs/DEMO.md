# WR-Sensor in 90 seconds

![WR-Sensor data flow and observability](assets/circuito-datos.gif)

*If the animation does not load, open the poster: [`assets/circuito-datos.png`](assets/circuito-datos.png).*

---

## For non-engineers

A sensor measures how much the river has risen. That reading travels through the system, gets
stored and — when the water crosses a level that matters — reaches the panel of the person watching
the basin.

What makes it real rather than a toy is five decisions you cannot see in the animation:

1. **It does not spam alerts.** If the river wobbles a centimetre all day, the operator does not get
   300 messages: they get one when the state genuinely changes (with a time window, not a bare
   threshold).
2. **It does not lose data.** The stored reading and the alert bookkeeping are written together: if
   the system dies halfway, on restart it resumes exactly where it stopped, neither inventing nor
   forgetting.
3. **It survives a broker outage.** If the message broker fails, ingestion retries with growing
   backoff and keeps anything it could not deliver for a later attempt.
4. **It does not lie about its state.** Every service exposes whether it is healthy; the repo's
   traffic light (CI) runs all 554 tests on every change, including those that need a real database
   and a real queue.
5. **It can be audited.** Every feature has a contract written before the code, plus an execution
   log with the real commands and results.

## The 5 stages of the animation

| # | What you see | In plain words |
|---|---|---|
| 1 | `data-simulator` → `sensor.lecturas` | The river "is measured": a reading with sensor, time and height is published. |
| 2 | `sensor.lecturas` → `ingestion-service` | The reading enters the system and is ordered per sensor, so two readings of the same river never step on each other. |
| 3 | `ingestion-service` → `TimescaleDB` + `outbox_alerta` | The reading is stored, its severity computed, and the alert notice recorded in the same operation. |
| 4 | `sensor.alertas` → `alerting-service` | Only a real state change becomes an alert (hysteresis, not a bare threshold). |
| 5 | `alerting-service` → `api-gateway`/SPA | The alert and the history reach the operator panel: map, 24 h series and live feed. |

The **OBSERVABILITY** strip at the bottom is what a technical reviewer looks at first: per-service
health, end-to-end correlation id, and the counters of the outbound queue and the dead-letter queue.

---

## For engineers

### One reading, step by step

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
    Q->>I: delivered by partition (x-consistent-hash, sensorId affinity)
    I->>I: physical range check · dedupe by natural key · severity computed
    I->>D: INSERT lectura + outbox_alerta (same transaction)
    I-->>Q: state-change event on sensor.alertas (via outbox)
    Q->>A: consume sensor.alertas
    A->>A: hysteresis: rise immediate, fall confirmed by window
    A-->>G: push over authenticated WebSocket /ws/alertas
    G->>G: map, live detail and alert feed
```

### Technical map

| Stage | Module | Contract | Where to look |
|---|---|---|---|
| 1 | `data-simulator` | `FEAT-0010` | `services/data-simulator/.../SimuladorService.java`, `ValorSintetico.java` |
| 2 | `ingestion-service` (consume) | `FEAT-0011`, `FIX-0005` | `.../LecturasRabbitConsumer.java` (`x-consistent-hash`, `queue.sensor.lecturas.pN`) |
| 3 | `ingestion-service` (persist) | `FIX-0003`, `FIX-0004`, `FIX-0006` | `.../R2dbcIngestaTransaccionalAdapter.java`, `.../OutboxAlertaPoller.java` |
| 4 | `alerting-service` | `FEAT-0012` | `services/alerting-service/.../GestorAlertas.java` |
| 5 | `api-gateway` + `web/` | `FEAT-0007`, `FEAT-0008`, `FEAT-0009`, `FEAT-0014`, `FEAT-0015` | `.../TablaRutas.java`, `web/src/features/` |
| — | query | `FEAT-0013`, `FEAT-0008` | `services/query-api/.../QueryService.java` |

Every row has tests traceable to the contract criterion (`BR-XXX`, `AC-XXX`, `AF-XX` in the test
name) and its log under `.sdd/runs/`.

### Observability: what to watch and where

| Signal | Where | What it tells you |
|---|---|---|
| Health | `GET /actuator/health` on each service | liveness/readiness, no guessing |
| Correlation | `X-Correlation-Id` header (gateway → services) | one request, one end-to-end trace |
| Outbound queue | `outbox_alerta` table (`estado`, `intentos`, `ultimo_error`) | pending alerts, retries and failures with cause |
| Rejections | `queue.sensor.lecturas.dlq` + logs `[ingestion] lectura rechazada motivo=…` | what was rejected and why (nothing is dropped silently) |
| Config circuit | `GET /api/ingestion/resiliencia` | breaker + TTL cache of the registry lookup (`FIX-0007`) |
| CI | Actions → [`.github/workflows/maven-build.yml`](../.github/workflows/maven-build.yml) | 6-service matrix × (unit + integration) |
| Audit | `.sdd/runs/` and `contracts/` | what was decided, when, and with what evidence |

### Run it on your machine

```bash
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --build          # 6 services, Postgres/TimescaleDB and RabbitMQ
open http://localhost:8084            # operator panel (served by the gateway)
```

Inject an anomaly and watch the whole circuit:

```bash
# the simulator and the ingestion status are only exposed by docker-compose.dev.yml
curl -X POST http://localhost:8081/api/simulador/iniciar
# each call alters readings for 10 s and one is published every 30 s, hence the loop
for i in 1 2 3 4; do curl -X POST http://localhost:8081/api/simulador/PARANA-RECONQUISTA/anomalia; sleep 9; done
# the reading exceeds the normal range → event on sensor.alertas → WS → alert feed in the panel
curl -s http://localhost:8090/api/ingestion/resiliencia | jq
```

Dev credentials, commands and troubleshooting: [`RUNBOOK.md`](RUNBOOK.md) §1–§3.

### Regenerate the animation

```bash
python tools/demo/render_circuito.py
# docs/assets/circuito-datos.gif  (74 frames, ~215 KB)
# docs/assets/circuito-datos.png  (poster)
```

The animation script has the 5 stages as a list: change the circuit there and re-render.
