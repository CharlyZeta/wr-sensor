# WR-Sensor — Runbook

Cómo construir, testear y correr los servicios localmente (desarrollo Windows).

## 1. Requisitos

- **JDK 25** (Amazon Corretto): `C:\Program Files\Amazon Corretto\jdk25.0.3_9`
- **Maven 3.9.9** (wrapper local — no está en PATH):
  `C:\Users\Gerardo\.m2\wrapper\dists\apache-maven-3.9.9-bin\33b4b2b4\apache-maven-3.9.9\bin\mvn.cmd`
- **Docker Desktop** corriendo (ITs con Testcontainers: postgres/rabbitmq/timescaledb).
- Repositorio local Maven `~/.m2` ya poblado → todo build con `-o` (offline).

## 2. Build + tests

Por cada módulo (`sensor-registry`, `data-simulator`, `ingestion-service`,
`alerting-service`):

```powershell
$env:JAVA_HOME = "C:\Program Files\Amazon Corretto\jdk25.0.3_9"
& "C:\Users\Gerardo\.m2\wrapper\dists\apache-maven-3.9.9-bin\33b4b2b4\apache-maven-3.9.9\bin\mvn.cmd" -o test
```

- Unit/assertion (`*Test`) corren sin Docker.
- ITs (`*IT`) corren con contenedores; invocarlos explícitamente:

```powershell
& …\mvn.cmd -o test -Dtest='FEAT0001MainFlowIT'
& …\mvn.cmd -o test -Dtest='FEAT0001MainFlowIT,FEAT0002MainFlowIT,FEAT0003MainFlowIT,FEAT0004MainFlowIT,FEAT0005MainFlowIT,FEAT0006MainFlowIT'
```

- `ingestion-service` IT usa TimescaleDB real cuando está disponible:

```powershell
$env:IT_TIMESCALE_IMAGE = "timescale/timescaledb:latest-pg16"   # docker pull previo
& …\mvn.cmd -o test -Dtest='FEAT0011MainFlowIT'
```

### Resumen de suites (verde al 2026-12-25)

| Módulo | Unit/assert | ITs | Total |
|---|---|---|---|
| `sensor-registry` | 89 | 43 | 132 |
| `data-simulator` | 23 | 1 | 24 |
| `ingestion-service` | 102 | 40 | 142 |
| `alerting-service` | 15 | 2 | 17 |
| `query-api` | 39 | 8 | 47 |
| `api-gateway` | 153 | 42 | 195 |
| **Total** | **421** | **136** | **557** |
| `web/` (SPA) | 63 | — | 63 |

> Los `*IT` no corren en `./mvnw test` (surefire los excluye): se ejecutan con
> `./mvnw -o test -Dtest='*IT'` desde `services/` y requieren Docker Desktop (los de `api-gateway`
> no: usan downstreams stub en proceso). En CI corren en el job `integration-tests` de
> `.github/workflows/maven-build.yml`, en paralelo por servicio (FEAT-0018).

## 3. Credenciales y config dev

Auth (sensor-registry): `admin@wrsensor.local` / `localdev` · `viewer@wrsensor.local` /
`localdev` (seed automático `DevUserSeeder`; email-único, upsert). En entornos
reales setear `AUTH_JWT_SECRET`.

Secretos/env relevantes: `AUTH_JWT_SECRET`, `R2DBC_*`, `RABBIT_*`, `REGISTRY_URL`
(consumida por ingestion), `INGESTION_R2DBC_URL`. RabbitMQ por defecto
`localhost:5672 guest/guest`.

En Docker Compose, las contraseñas salen de `DB_PASSWORD` (Postgres y TimescaleDB) y
`RABBIT_PASSWORD`, con default `wrsensor`: en desarrollo no hace falta configurar nada. Para usar otras,
copiá `.env.example` a `.env`. Postgres las guarda al crear el volumen, así que cambiarlas después
requiere `docker compose down -v`, que borra los datos. Los servicios corren con un usuario sin
privilegios (`app`, uid 10001).

## 4. Correr los servicios localmente

Orquestación local (docker-compose.yml raíz):

1. Empaquetar los servicios (primera vez puede requerir red para cachear
   `maven-jar-plugin`): `cd services` → `mvn -o install -DskipTests` (o sin `-o`
   la primera vez).
2. `cd ..` → `docker compose up -d --build`
3. `docker compose ps` — **sólo `api-gateway` publica puerto** (:8084, FEAT-0007): REST y WS
   entran por ahí. Los demás servicios (registry :8080, simulator :8081, query-api :8082,
   alerting :8083, ingestion) quedan en la red interna de Compose.
4. `docker compose down -v` para reinicio limpio (borra volúmenes).

### Acceso directo para desarrollo (FEAT-0007)

El default cierra los puertos de los servicios de aplicación (punto de entrada único +
rate limiting). Para debug directo — curl a cada servicio, probar el simulador sin pasar por
el gateway, inspeccionar un WS — usar el override:

```powershell
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --build
```

Ese override (`docker-compose.dev.yml`) republica :8080/:8081/:8082/:8083 y **anula** la
protección del punto de entrada único: no usarlo fuera de la máquina de desarrollo.

### Sensores de desarrollo (FIX-0010)

El override también activa el seed de sensores: al arrancar, `sensor-registry` crea los 6 sensores
del simulador con el mismo `id` que publica (`UUID.nameUUIDFromBytes(codigo)`). Sin esas filas, todas
las lecturas van a la DLQ con `SENSOR_UNKNOWN`.

| Variable | Default | Con el override |
|---|---|---|
| `REGISTRY_SEED_SENSORES` | *(vacía: no crea sensores)* | `classpath:seed-sensores-dev.sql` |

- Los rangos y la histéresis del seed son **valores de demo**, no umbrales oficiales.
- El seed nunca modifica un sensor existente. Si ya había uno con el mismo código y otro `id` (por
  ejemplo, creado por la API), sus lecturas siguen yendo a la DLQ. Para reiniciar los datos de
  desarrollo, con el override (borra **todos** los volúmenes, incluido el histórico):

```powershell
docker compose -f docker-compose.yml -f docker-compose.dev.yml down -v
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --build
```

- La lista de códigos, ids y unidades está en `infra/contratos/sensores-dev.csv`. Un test del
  simulador y otro del registry la verifican: si cambia un solo lado, falla uno de los dos.
- Los puertos por default de los servicios (8081 simulador, 8082 `query-api`, 8083
  `alerting-service`) se cambian con `SERVER_PORT`. Si se cambia uno, hay que actualizar también el
  gateway y el override.

Verificación rápida, con el simulador iniciado y 2 ciclos de 30 s:

```powershell
docker compose exec rabbitmq rabbitmqctl -q list_queues name messages   # la DLQ de lecturas en 0
```

### Ajustar el gateway (límites, rutas, timeouts)

Todo es configuración, sin recompilar:

```powershell
# límites más estrictos para login y ventana de lectura larga, vía entorno
$env:GATEWAY_RL_EXPIRACION = "600"          # segundos que sobrevive una clave inactiva
$env:GATEWAY_CONFIAR_XFF   = "false"        # true = usar X-Forwarded-For como clave (sólo tras un proxy confiable)
docker compose up -d api-gateway
```

Los valores por clase (`default` 300/60 s burst 100, `login` 10/60 s burst 10,
`lectura` 120/60 s burst 60, `ws` 30/60 s burst 30), las rutas y los `timeout-ms` viven en
`services/api-gateway/src/main/resources/application.yml`. Verificación rápida del límite:

```powershell
1..12 | % { (Invoke-WebRequest -Method POST http://localhost:8084/api/auth/login -SkipHttpErrorCheck).StatusCode }
# → diez 200 y luego 429 con Retry-After
```

También se puede ejecutar un servicio suelto con Spring Boot para debug:

```powershell
cd D:\ProyectosDual\WR-Sensor\services\api-gateway
$env:JAVA_HOME = "C:\Program Files\Amazon Corretto\jdk25.0.3_9"
& …\mvn.cmd -o spring-boot:run
```

Flujo de prueba end-to-end manual:

```powershell
# 1) login (registry) → token   (POST http://localhost:8084/api/auth/login)
# 2) sensores: el override de dev ya crea los 6 del simulador (ver "Sensores de desarrollo")
# 3) simulator: POST http://localhost:8081/api/simulador/iniciar → publica cada 30 s (no pasa por el gateway)
# 4) resumen: GET http://localhost:8084/api/sensores/resumen → 6 sensores con ultimaLectura
# 5) ingestion consume y persiste; alerting notifica por ws://localhost:8084/ws/alertas
```

## 5. Schema del evento `sensor.lecturas` (FIX-0006)

El evento lleva `schemaVersion` (`MAYOR.MENOR`), `eventId`, `sequence` y `calidad` informativa
(payload completo en `docs/ARQUITECTURA.md` §2). Convivencia:

- El **publisher** publica la versión configurada: `SIMULADOR_SCHEMA_VERSION` (default `1.0`).
- El **consumer** de ingestion declara qué soporta y cómo reaccionar:
  `INGESTION_SCHEMA_VERSION` (default `1.0`) e `INGESTION_SCHEMA_TOLERAR_MAYORES` (default
  `true`). Con `true`, una versión mayor desconocida se procesa con WARN; con `false` se rechaza
  a la DLQ con motivo `SCHEMA_UNSUPPORTED`.
- El **payload legado** (sin `schemaVersion`) sigue siendo válido: se procesa y se registra un
  INFO de "evento legado" con contador, para poder decidir el cierre de la ventana con datos.

Inspeccionar el evento que está circulando:

```powershell
docker compose exec rabbitmq rabbitmqadmin get queue=queue.sensor.lecturas.p0 count=1
# o, sin ack y con detector de huecos:
docker compose logs ingestion-service | Select-String "hueco de secuencia|evento legado|mayor desconocida"
```

Para verificar el rechazo por versión inválida (queda en la DLQ con `x-rechazo`):

```powershell
docker compose exec rabbitmq rabbitmqadmin publish exchange=sensor.lecturas routing_key=lectura.<id> \
  payload='{"schemaVersion":"uno","sensorId":"<id>","timestamp":"2026-09-13T10:00:00Z","valor":1,"unidadMedida":"METROS"}'
docker compose exec rabbitmq rabbitmqadmin get queue=queue.sensor.lecturas.dlq count=1
```

## 6. Escalado horizontal de `ingestion-service` (FIX-0005)

El consumo está **particionado por `sensorId`**: el exchange `x-consistent-hash`
`sensor.lecturas.part` reparte las lecturas entre `N` colas
`queue.sensor.lecturas.p0 … p{N-1}` y cada instancia consume un subconjunto **disjunto**.
Eso garantiza afinidad sensor → partición → instancia (orden por sensor y estado en memoria
`ultimaSeveridad` coherente).

1. Habilitar el exchange type en el broker: `docker-compose.yml` monta
   `infra/rabbitmq/enabled_plugins` con `rabbitmq_consistent_hash_exchange` (viene incluido en
   la distribución de RabbitMQ, pero hay que habilitarlo). Verificación:
   `docker compose exec rabbitmq rabbitmq-plugins list -e | grep consistent_hash`.
2. Definir particiones: `INGESTION_PARTICIONES_TOTAL=4` (default). Escalar requiere asignar a
   cada instancia su subconjunto (no se puede con un único `--scale` porque todas las réplicas
   comparten entorno); usar un servicio por instancia o un override:

   ```yaml
   # docker-compose.override.yml
   services:
     ingestion-service:
       environment:
         INGESTION_PARTICIONES_TOTAL: 4
         INGESTION_PARTICIONES_ASIGNADAS: "0,1"     # instancia A
   ```
3. Verificar el reparto: en la consola de RabbitMQ (`http://localhost:15672`) cada cola
   `queue.sensor.lecturas.p{i}` debe tener **1** consumer como máximo, y las particiones sin
   consumer deben acumular mensajes (la instancia emite un **WARN** al arrancar listándolas).
   Nada se pierde: los mensajes quedan en su cola hasta que aparezca un consumer.
4. **Cambiar `total`** (rebalanceo): el anillo del hash se recalcula, así que hay que hacer
   **reinicio coordinado** de todas las instancias. Procedimiento: detener instancias →
   cambiar `INGESTION_PARTICIONES_TOTAL` en todas → arrancar de nuevo (cada una declara la
   topología completa). No hay rebalanceo en caliente.
5. **Migración desde la cola única** (`queue.sensor.lecturas`, previa a FIX-0005): drenar
   antes de retirarla, o aceptar el reproceso (la clave de idempotencia de FIX-0003 evita
   duplicados). Drenaje:

   ```powershell
   docker compose exec rabbitmq rabbitmqctl purge_queue queue.sensor.lecturas
   # o consumirla sin ack para inspeccionar:
   docker compose exec rabbitmq rabbitmqadmin get queue=queue.sensor.lecturas count=100
   ```

6. Si el broker no soporta el exchange type (plugin sin habilitar) la instancia registra
   **ERROR** y **no** arranca el consumo: nunca degrada a consumir sin particionar.

## 7. Resiliencia del lookup de config (FIX-0007)

`ingestion-service` resuelve la config de cada sensor contra `sensor-registry` por HTTP. Para que
una caída del registry no tumbe el consumo, el lookup tiene **timeouts explícitos**, un **circuit
breaker** y una **cache con TTL + last-known-good**:

| Pieza | Config (env) | Default |
|---|---|---|
| Timeout de respuesta | `INGESTION_REGISTRY_TIMEOUT` | 2000 ms |
| Timeout de conexión | `INGESTION_REGISTRY_CONEXION_TIMEOUT` | 1000 ms |
| TTL de cache de config | `INGESTION_REGISTRY_CACHE_TTL` | 300 s |
| Fallos consecutivos para abrir | `INGESTION_CIRCUITO_FALLOS` | 5 |
| Segundos abierto (→ semi-abierto) | `INGESTION_CIRCUITO_SEGUNDOS_ABIERTO` | 30 |
| Éxitos en semi-abierto para cerrar | `INGESTION_CIRCUITO_EXITOS_CERRAR` | 2 |

Comportamiento:

- Sensor **en cache fresca** → se resuelve sin red.
- Sensor **en cache vencida** → se refresca; si el registry falla o el circuito está abierto, se
  usa la copia vencida con WARN (config vieja antes que perder lecturas).
- Sensor **nunca visto** + registry caído → la lectura va a la DLQ con
  `x-rechazo: REGISTRY_UNAVAILABLE` (no se pierde silenciosamente).
- Token del registry **rechazado (401)** → se invalida y se revalida una vez; no deja el servicio
  en fallo permanente.
- `ingestion.messaging.retry-max-attempts` **no se usa** (reintentos fuera de alcance en FIX-0007):
  el camino de fallo es la DLQ. Queda como deuda explícita hasta un work item de reintentos.

Estado del circuito (endpoint interno, sin auth, no expone datos de sensores). En el compose base
`ingestion-service` no publica puerto (es sólo consumer), así que se consulta **con el override de
desarrollo**, que lo expone en `:8090`:

```powershell
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d
Invoke-WebRequest http://localhost:8090/api/ingestion/resiliencia | Select-Object -Expand Content
# → {"circuito":"CERRADO","fallosConsecutivos":0,"llamadas":12,"cacheTamano":6, ...}
```

Los logs también marcan las transiciones: `WARN ... circuit breaker del registry ABIERTO` e
`INFO ... SEMIABIERTO`/`CERRADO`. Si el circuito queda abierto mucho tiempo, revisar
`sensor-registry` y su healthcheck (`docker compose ps sensor-registry`).

## 8. Habilitadores del frontend: CORS, WS autenticado y resumen (FEAT-0008)

### CORS por entorno

| Entorno | `GATEWAY_CORS_ORIGENES` | Efecto |
|---|---|---|
| Producción (SPA servido por el gateway) | *(vacío, default)* | same-origin only: el navegador no necesita CORS |
| Desarrollo (SPA con Vite) | `http://localhost:5173` | habilita ese origen; varios separados por coma |
| Consumidor externo | el origen real | agregarlo a la lista, nunca `*` en producción |

```powershell
# dev: SPA en Vite contra el gateway del compose
$env:GATEWAY_CORS_ORIGENES = "http://localhost:5173"
docker compose up -d api-gateway

# preflight (lo responde el gateway: 204, sin cupo y sin downstream)
curl -i -X OPTIONS http://localhost:8084/api/sensores/resumen `
  -H 'Origin: http://localhost:5173' -H 'Access-Control-Request-Method: GET' `
  -H 'Access-Control-Request-Headers: Authorization'
# → HTTP/1.1 204 · Access-Control-Allow-Origin: http://localhost:5173 · Access-Control-Max-Age: 3600

# origen no permitido → 403 sin headers Access-Control-*
curl -i -X OPTIONS http://localhost:8084/api/sensores/resumen `
  -H 'Origin: http://otro.example' -H 'Access-Control-Request-Method: GET'
```

Otros knobs: `GATEWAY_CORS_MAX_AGE` (segundos), `gateway.cors.metodos|headers|headers-expuestos|
permitir-credenciales` (por default `false`: el token viaja en header, no en cookies). Un `Origin`
igual al del propio gateway **no** es un request CORS (el navegador lo manda en POST y en el
handshake WS): pasa sin headers y sin bloqueo.

### Autenticar un WebSocket a mano

`/ws/alertas` y `/ws/sensores/{id}` exigen JWT válido + rol `ADMIN`/`VIEWER`
(`gateway.ws.roles-permitidos`, `gateway.ws.jwt-secreto` = `AUTH_JWT_SECRET`):

```powershell
$token = (Invoke-RestMethod -Method POST http://localhost:8084/api/auth/login `
  -ContentType 'application/json' `
  -Body '{"email":"viewer@wrsensor.local","password":"localdev"}').token

# navegador / websocat: el token va por query string (el upgrade no acepta headers propios)
websocat "ws://localhost:8084/ws/alertas?token=$token"

# cliente no navegador: también vale el header
websocat -H="Authorization: Bearer $token" ws://localhost:8084/ws/alertas

# sin token → 401 UNAUTHENTICATED y el downstream no recibe ninguna conexión
curl -i http://localhost:8084/ws/alertas -H 'Upgrade: websocket' -H 'Connection: Upgrade'
```

El token del query string **no** se loguea (la línea de acceso registra sólo el path) ni se propaga
al downstream. Si el nodo queda detrás de un terminador TLS, setear `X-Forwarded-Proto`/`-Host`
para que la detección de same-origin siga funcionando.

### Resumen del mapa

```powershell
curl -s http://localhost:8084/api/sensores/resumen -H "Authorization: Bearer $token"
# → [{"id":"…","codigo":"S-01",…,"ultimaLectura":{"valor":21.5,"timestamp":"…","severidad":"NORMAL","calidad":"OK"}}]
```

Configuración (`services/query-api/src/main/resources/application.yml`, prefijo `query.registry`):

| Pieza | Env | Default |
|---|---|---|
| URL del registry | `REGISTRY_URL` | `http://localhost:8080` |
| Credenciales de servicio (VIEWER) | `QUERY_REGISTRY_EMAIL` / `QUERY_REGISTRY_PASS` | `viewer@wrsensor.local` / `localdev` |
| Timeout de respuesta | `QUERY_REGISTRY_TIMEOUT_MS` | 5000 ms |
| Timeout de conexión | `QUERY_REGISTRY_CONEXION_TIMEOUT_MS` | 2000 ms |
| Página del listado keyset | `QUERY_REGISTRY_LIMIT_PAGINA` | 200 |
| Tope de sensores | `QUERY_REGISTRY_MAX_SENSORES` | 5000 |

Si el registry no responde, el endpoint devuelve `502 REGISTRY_UNAVAILABLE` (nunca una lista
parcial). El resumen es la fuente del mapa y del listado del SPA (`FEAT-0009`).

## 9. Seguridad del punto de entrada (FIX-0008)

Todo el endurecimiento vive en el `api-gateway` (es el único punto de entrada publicado y el host del
SPA) y es **configuración**, no código: `gateway.seguridad.*` en
`services/api-gateway/src/main/resources/application.yml`.

### Secreto del handshake WebSocket (hallazgo S1 de la revisión de seguridad)

El gateway valida el JWT del upgrade WS, así que **necesita el mismo `AUTH_JWT_SECRET`** que
`sensor-registry`. Antes no se le pasaba: caía al default de desarrollo (público en el repo) y
cualquiera podía **forjar un token `ADMIN`/`VIEWER`** y abrir la telemetría y las alertas.

```powershell
# 1) el secreto debe llegar al gateway (y ser el mismo que usa el registry)
docker compose config | Select-String 'AUTH_JWT_SECRET'
docker compose exec api-gateway printenv AUTH_JWT_SECRET

# 2) un token firmado con el secreto de desarrollo NO debe abrir el WS en un entorno real
#    (rotar AUTH_JWT_SECRET y reintentar el handshake: 401 UNAUTHENTICATED)
curl.exe -i -N -H "Connection: Upgrade" -H "Upgrade: websocket" -H "Sec-WebSocket-Version: 13" `
  -H "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==" "http://localhost:8084/ws/alertas?token=$forjado"
```

**Fail-fast:** con un perfil que no sea de desarrollo (`gateway.seguridad.perfiles-desarrollo`, por
default `dev`/`local`/`test`) el gateway **no arranca** si el secreto sigue siendo el de desarrollo;
en desarrollo arranca con un `WARN` que lo dice explícitamente (para no romper `docker compose up` sin
configurar nada).

### Headers de seguridad y CSP

El gateway aplica los headers a **toda** respuesta (API, SPA y errores) y **descarta** los que mande
el downstream, así que aparecen una sola vez y no pueden ser pisados por un servicio comprometido:

| Header | Default | Config |
|---|---|---|
| `Content-Security-Policy` | `script-src 'self'` (sin `unsafe-inline`/`unsafe-eval`), `img-src` con los tiles de OSM, `connect-src 'self' ws: wss:`, `object-src 'none'`, `frame-ancestors 'none'` | `gateway.seguridad.content-security-policy` / `GATEWAY_CSP` |
| `X-Content-Type-Options` | `nosniff` | fijo |
| `Referrer-Policy` | `no-referrer` (los tiles de terceros no reciben la URL del panel) | fijo |
| `X-Frame-Options` | `DENY` (anti clickjacking del panel) | fijo |
| `Permissions-Policy` | `geolocation=(), camera=(), microphone=()` | `gateway.seguridad.permisos-politica` |
| `Cross-Origin-Resource-Policy` | `same-origin` | fijo |
| `Strict-Transport-Security` | `max-age=31536000; includeSubDomains` **sólo** si la request llegó por HTTPS (`X-Forwarded-Proto: https`) | `gateway.seguridad.hsts` / `GATEWAY_HSTS` |

La CSP es la segunda línea de defensa del token (que vive en `sessionStorage`): si alguien lograra
inyectar un `<script>` inline, la CSP lo bloquea. `style-src` sí permite `'unsafe-inline'` porque
Leaflet manipula estilos; es una excepción **documentada** y no habilita scripts.

```powershell
# verificar headers (en PowerShell usar curl.exe: `curl` es alias de Invoke-WebRequest)
curl.exe -sS -D - -o NUL http://localhost:8084/
curl.exe -sS -D - -o NUL http://localhost:8084/api/sensores/resumen -H "Authorization: Bearer $token"
# HSTS sólo con TLS adelante:
curl.exe -sS -D - -o NUL -H "X-Forwarded-Proto: https" http://localhost:8084/
```

### Hosting del SPA y contrato de la API (hallazgo S2/A6)

El gateway sirve el SPA desde `classpath:/static/` (`gateway.seguridad.static-location`) con una regla
explícita de resolución:

| Request | Respuesta |
|---|---|
| `/`, `/login`, `/mapa`, `/sensores/**` (configurables) | `200 text/html` del índice, `Cache-Control: no-store` |
| `/assets/<nombre>-<hash>.<ext>` existente | `200` con `Cache-Control: public, max-age=31536000, immutable` |
| `/assets/noexiste.js` (o cualquier path con extensión que no existe) | `404 ROUTE_NOT_FOUND` (**nunca** el índice) |
| `/api/**` no declarado | `404 ROUTE_NOT_FOUND` en JSON (contrato de FEAT-0007 intacto) |
| `/ws/**` declarado sin upgrade | `426 WS_UPGRADE_REQUIRED`; sin token válido → `401 UNAUTHENTICATED` |
| `/..%2f..%2fapplication.yml`, `/WEB-INF/web.xml` | `404`, sin leer nada fuera de `static/` |

```powershell
curl.exe -i http://localhost:8084/                       # 200 text/html
curl.exe -i http://localhost:8084/sensores/abc           # 200 text/html (ruta de cliente)
curl.exe -i http://localhost:8084/api/loquesea           # 404 JSON ROUTE_NOT_FOUND
curl.exe -i http://localhost:8084/assets/noexiste.js     # 404 (nunca 200 con HTML)
curl.exe -i "http://localhost:8084/..%2f..%2fapplication.yml"
```

> El SPA **construido** se copia a `services/api-gateway/src/main/resources/static/` (carpeta generada,
> no versionada). Sin build, esas rutas responden `404` y el gateway lo registra en el log.

## 10. SPA del operador (`web/`) — FEAT-0009

El frontend vive en **`web/`** (Vite + React + TypeScript) y se **sirve desde el gateway** (mismo
origen), así que no hay CORS ni URLs absolutas. Requiere **Node ≥ 22** (en este entorno: Node 26.3.0 /
npm 11.16.0; no hay pnpm/yarn).

### Desarrollo (proxy, sin CORS)

```powershell
# 1) el gateway tiene que estar arriba (docker compose up -d; sólo publica :8084)
cd web
npm ci                     # reproducible, sobre el lockfile versionado
npm run dev                # http://localhost:5173
```

`vite.config.ts` **proxya** `/api` y `/ws` al gateway (`http://localhost:8084`, override con
`VITE_PROXY_TARGET`): el navegador ve un único origen, igual que en producción, y por eso **no hace
falta** habilitar CORS para desarrollar. El dev server escucha sólo en `localhost` a propósito (con
credenciales del operador, no debe quedar expuesto en la LAN).

### Tests y calidad

```powershell
cd web
npm test               # vitest run (jsdom + Testing Library + MSW)
npm run test:coverage  # cobertura v8
npm run typecheck      # tsc -b (estricto)
npm run lint           # eslint (prohíbe dangerouslySetInnerHTML/innerHTML y console.*)
npm run build          # tsc -b && vite build → web/dist
npm run e2e            # Playwright (requiere el stack levantado)
```

Variables del SPA (todas se **inlinean en el build**: nunca poner secretos): ver `web/.env.example`.
Las relevantes son `VITE_API_BASE` (vacío = mismo origen), `VITE_RESUMEN_REFRESCO_MS` (default
30 000 ms), `VITE_TILES_URL`/`VITE_TILES_ATRIBUCION`, `VITE_LOCALE`.

### Detalle en vivo (FEAT-0014)

El detalle del sensor (`/sensores/{id}`) combina el **WebSocket** de lecturas con el **histórico
keyset**:

| Variable | Default | Para qué |
|---|---|---|
| `VITE_SERIE_HORAS` | `24` | ventana de la serie temporal |
| `VITE_SERIE_MAX_PUNTOS` | `2000` | tope de puntos pedidos al histórico (protege el cupo `lectura` de 120/min) |
| `VITE_SERIE_REFRESCO_MS` | `60000` | refresco de respaldo del histórico **sólo** mientras el WS no entrega datos |
| `VITE_TABLA_FILAS` | `25` | filas visibles de la tabla de últimas lecturas |
| `VITE_DATO_VENCIDO_MS` | `120000` | a partir de cuándo el último dato se marca como vencido |
| `VITE_WS_BACKOFF_BASE_MS` / `_FACTOR` / `_TOPE_MS` | `1000` / `2` / `30000` | backoff exponencial con jitter de la reconexión |
| `VITE_WS_MAX_INTENTOS` | `6` | intentos antes de quedar en `pausado` (con la hora del último dato) |

```powershell
# el WS del detalle se puede probar a mano (el token va en el query: FEAT-0008)
$token = (Invoke-RestMethod -Method POST http://localhost:8084/api/auth/login `
  -ContentType 'application/json' `
  -Body '{"email":"viewer@wrsensor.local","password":"localdev"}').token
websocat "ws://localhost:8084/ws/sensores/<uuid-del-sensor>?token=$token"
# → {"sensorId":"…","timestamp":"…","valor":21.5,"unidadMedida":"CELSIUS","calidad":"OK"}
# el payload NO trae severidad: el detalle la toma del último dato conocido (histórico/resumen)
```

La ventana de 24 h con frecuencia de 30 s supera el `limit` máximo del histórico (1000), así que el
SPA **encadena el cursor** hasta cubrir la ventana o llegar a `VITE_SERIE_MAX_PUNTOS`; si trunca, lo
dice en la leyenda de la serie.

### Alertas en vivo (FEAT-0015)

El feed de alertas confirmadas se alimenta de `WS /ws/alertas?token=` y vive en **una sola conexión
por pestaña** (la abre el shell, no cada vista):

| Variable | Default | Para qué |
|---|---|---|
| `VITE_ALERTAS_MAX` | `200` | tope de entradas del feed en memoria (las más antiguas se descartan) |
| `VITE_ALERTAS_DEBOUNCE_MS` | `2000` | agrupa una ráfaga de alertas en **una** recarga del resumen |

```powershell
# probar el feed a mano
websocat "ws://localhost:8084/ws/alertas?token=$token"
# → {"sensorId":"…","severidadNueva":"CRITICAL","confirmada":true,"timestamp":"…"}
```

El feed es **efímero**: las alertas no se persisten (el historial consultable está fuera de alcance),
así que la UI avisa que se pierden al recargar. Una **normalización** (bajada de severidad) se
distingue y **no** cuenta como crítica no leída. Al recibir una alerta, el mapa refresca el resumen
**una vez por ráfaga** (no una vez por alerta) para no agotar el cupo de `lectura`.

### Administración y demo (FEAT-0016)

La administración de sensores (`/admin/sensores`, `/sensores/nuevo`, `/sensores/{id}/editar`) es sólo
para `ADMIN`: usa el CRUD del registry tal como está (alta con todos los campos, edición con el
**subset** de configuración, baja **lógica**) y muestra los errores por `code`
(`SENSOR_CODE_DUPLICATED` se marca en el campo `codigo`; otros códigos, en el resumen del formulario).

| Variable | Default | Para qué |
|---|---|---|
| `VITE_SIMULADOR_URL` | *(vacío)* | base del `data-simulator` para el **panel de demo**. Vacío ⇒ el panel no se muestra |

El **panel de demo** existe sólo porque el simulador **no tiene ruta en el gateway** (FEAT-0008
BR-010). Para usarlo en desarrollo hay que levantar el override y apuntar la variable:

```powershell
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d
# en web/.env.local
# VITE_SIMULADOR_URL=http://localhost:8081
```

Reglas del CRUD que conviene tener presentes al probarlo: las **escrituras no se reintentan solas**
(ante `429` se avisa, se conservan los datos y se espera el `Retry-After`), la baja pide confirmación
y dice "queda INACTIVO" (no "se elimina"), y un sensor `INACTIVO` no ofrece edición: se reactiva
cambiando su estado a `ACTIVO`.

### Servirlo desde el gateway

Dos caminos, ambos con el SPA dentro del jar/imagen del gateway:

```powershell
# A) Docker (lo normal): la imagen construye el SPA en un stage de Node y lo monta en /app/static/
docker compose up -d --build api-gateway
curl.exe -i http://localhost:8084/            # 200 text/html (índice del SPA)

# B) Local sin Docker: build del SPA + profile opt-in de Maven
cd web; npm ci; npm run build; cd ..
& $mvn -o -f services/api-gateway/pom.xml package -Pcon-spa   # copia web/dist a target/classes/static
```

El profile `con-spa` **sólo copia** `web/dist` (no invoca npm), así que el ciclo `mvn -o test` del
backend sigue siendo offline: el build del SPA es la única pieza que necesita red. La ubicación de
los estáticos es configuración (`GATEWAY_STATIC_LOCATION`): `classpath:static/` por default y
`file:/app/static/` en la imagen Docker.

### Qué verificar del hosting

```powershell
curl.exe -i http://localhost:8084/                        # 200 text/html, Cache-Control: no-store
curl.exe -i http://localhost:8084/sensores/abc             # 200 text/html (ruta de cliente)
curl.exe -i http://localhost:8084/api/loquesea             # 404 JSON ROUTE_NOT_FOUND (nunca HTML)
curl.exe -i http://localhost:8084/assets/noexiste.js       # 404 (nunca 200 con el índice)
curl.exe -sS -D - -o NUL http://localhost:8084/ | Select-String 'Content-Security-Policy'
```

Si el SPA se sirve pero la CSP bloquea el mapa, revisar `gateway.seguridad.content-security-policy`:
el origen de los tiles tiene que estar en `img-src` (ver §9).

> **e2e (Playwright)**: los escenarios viven en `web/e2e/` y corren contra el **build real** servido
> por un stub que replica las reglas del gateway (mismo origen, CSP, 404 JSON de la API, fallback de
> rutas del cliente) y el contrato de los endpoints y WebSocket usados. No necesita Docker:
>
> ```powershell
> cd web
> npm run build                     # el stub sirve web/dist
> npx playwright install chromium   # una vez
> npm run e2e                       # levanta el stub en :8085 y corre los 9 escenarios
> # o contra un stack ya levantado:
> $env:E2E_BASE_URL = "http://localhost:8084"; npm run e2e
> ```
>
> Cubre: hosting/seguridad (headers, 404 de la API sin HTML, token fuera de la URL), sesión y mapa,
> errores por `code` (credenciales y 502 del resumen), detalle con serie y valor en vivo por WS, feed
> de alertas con contador, y el CRUD (alta, código duplicado, baja lógica y `VIEWER` sin acceso).

> **NOTA:** el SPA construido se copia a `services/api-gateway/src/main/resources/static/` sólo si se
> usa el flujo manual; esa carpeta es **generada** y no se versiona.

## 11. Métricas y tablero (FEAT-0020)

```powershell
docker compose -f docker-compose.yml -f docker-compose.dev.yml --profile observabilidad up -d --build
Invoke-RestMethod -Method Post http://localhost:8081/api/simulador/iniciar
```

El tablero está en <http://localhost:3000>, sin login y solo desde la misma máquina. El usuario `admin`
usa `GRAFANA_ADMIN_PASSWORD` (default `localdev`). Sin `--profile observabilidad` el stack levanta igual
que siempre. Para apagar todo hay que repetir el perfil: `docker compose --profile observabilidad down`.

Los paneles del gateway dicen "sin tráfico" hasta que alguien lo usa: alcanza con abrir
<http://localhost:8084> e iniciar sesión.

Cada servicio expone `/actuator/health` y `/actuator/prometheus` en un puerto de gestión que no se publica
al host. Se cambia con `MANAGEMENT_PORT`:

| Servicio | Puerto | | Servicio | Puerto |
|---|---|---|---|---|
| `sensor-registry` | 9080 | | `alerting-service` | 9083 |
| `data-simulator` | 9081 | | `api-gateway` | 9084 |
| `query-api` | 9082 | | `ingestion-service` | 9085 |

| Variable | Qué ajusta | Default |
|---|---|---|
| `INGESTION_METRICAS_OUTBOX_INTERVALO_MS` | Cada cuánto se cuenta el outbox | 15000 |
| `INGESTION_METRICAS_LATENCIA_SLO` | Límites del histograma de latencia | 10 ms a 300 s |
| `INGESTION_METRICAS_TRANSACCION_SLO` | Límites del histograma de la transacción | 1 ms a 10 s |
| `GATEWAY_METRICAS_HTTP_SLO` | Límites del histograma HTTP del gateway | 5 ms a 10 s |

Cómo leer los números:

- **Latencia de punta a punta:** compara el reloj del simulador con el de `ingestion-service`. Solo vale con
  los dos en el mismo host. Las lecturas con fecha posterior al commit no entran y suman en
  `wrsensor_lectura_reloj_desfasado_total`.
- **Percentiles:** son estimaciones dentro de los límites del histograma. Con pocas lecturas (el simulador
  publica 6 cada 30 segundos) no representan el rendimiento del sistema.
- **Resultados:** se cuentan entregas. Filas en `lectura` = `persistida` + `error_sensor`.
- **Transacción:** incluye la espera de una conexión del pool.
- **Antigüedad del outbox:** cuenta filas `PENDIENTE` y `ENVIANDO`. Las `FALLIDO` se ven en su propia serie:
  ya agotaron los reintentos y harían crecer la antigüedad para siempre.
- **Latencia del gateway:** excluye `/ws/**`, porque una sesión WebSocket figura como un pedido que dura lo
  que dura la sesión.

La lista completa de métricas está en `contracts/FEAT-0020.md`.

## 12. Orquestación SDD-GL

- Orquestador: `CLAUDE.md` (Claude Code) / `AGENTS.md` (Antigravity). Arranque: leer
  `contracts/[ID].md` → DRAFT/GATE → `sdd-gate`; APPROVED/LOOP → `sdd-loop`;
  RESOLVED → work item completo.
- Auditoría de cada Loop: `.sdd/runs/FEAT-XXXX-<timestamp>.md` (Glass Box).





