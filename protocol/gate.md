# SDD-GL Gate Protocol

## Propósito

El modo Gate opera cuando el Contract está en `Status: DRAFT`.
El proceso no genera código en este modo.
El único output válido es un Contract más completo o un Contract listo para aprobar.

---

## Cuándo se activa

- Al arrancar cualquier work item nuevo (FEAT o FIX)
- Cuando el Loop detecta una ambigüedad y escribe en Ambiguity Log
- Cuando el humano rechaza un Contract y lo vuelve a DRAFT

---

## Comportamiento en modo Gate

### Paso 1 — Si no existe Contract
Generar Contract en DRAFT con Intent y Use Case básico inferido de la descripción.
Detenerse. Esperar revisión humana antes de continuar.

### Paso 2 — Si existe Contract en DRAFT: selección de perfil y checklist estructural

El modo Gate evalúa el perfil de gobernanza especificado en el encabezado `# Gate-Mode: EXPRESS | STRICT` (o inferido según el tipo de contrato):

#### Perfiles de Gobernanza:
*   **⚡ GATE-EXPRESS (Modo Rápido / Fatiga Cero)**:
    *   **Cuándo se usa**: Por defecto en `FIX-XXXX` (bugfixes), o en `FEAT-XXXX` cuando se especifica `# Gate-Mode: EXPRESS` (features atómicas, 1 sola entidad).
    *   **Comportamiento**: El agente completa **todas las secciones requeridas en un solo paso**, ejecuta la validación de consistencia y presenta inmediatamente el resumen pre-aprobación. Requiere solo **1 punto de revisión humana**.
*   **🛡️ GATE-STRICT (Modo Riguroso / Dominio Complejo)**:
    *   **Cuándo se usa**: Por defecto en `FEAT-XXXX` cuando no se indica lo contrario, o con `# Gate-Mode: STRICT` (lógica financiera, múltiples entidades, reglas críticas).
    *   **Comportamiento**: Completa **una sola sección por iteración** y espera validación intermedia humana antes de avanzar a la siguiente.

#### Checklists Estructurales:

##### A. Para contratos de Feature (ID: FEAT-XXXX):

| Sección             | Condición mínima                                          |
|---------------------|-----------------------------------------------------------|
| User Story          | `Como / Quiero / Para` con **un solo objetivo** (`STORY_MISSING`, `STORY_MULTI_GOAL`) |
| Main Flow           | Al menos 3 pasos numerados                                |
| Alternative Flows   | Al menos 1 AF-XX (o explícitamente "ninguno")             |
| Business Rules      | Al menos 1 BR-XXX expresado como invariante verificable   |
| Acceptance Criteria | Al menos 1 AC-XXX en formato GIVEN/WHEN/THEN              |
| Ambiguity Log       | Sin ítems `- [ ]` sin resolver                            |
| Inferred Assumptions | Sin ítems `- [ ]`; si no hay inferencias → `- [x] Ninguno` |
| Presupuesto         | ≤7 BR, ≤8 AC, ≤5 AF, ≤9 pasos (`BUDGET_EXCEEDED`)          |

##### B. Para contratos de Bugfix (ID: FIX-XXXX):

| Sección             | Condición mínima                                          |
|---------------------|-----------------------------------------------------------|
| User Story          | `Como / Quiero / Para` (sin lint de objetivo único) |
| Reproduction Steps  | Al menos 3 pasos numerados (admite `## Pasos`)            |
| Acceptance Criteria | Al menos 1 AC-XXX (por ejemplo, AC-001) en GIVEN/WHEN/THEN |
| Ambiguity Log       | Sin ítems `- [ ]` sin resolver                            |
| Inferred Assumptions | Sin ítems `- [ ]`; si no hay inferencias → `- [x] Ninguno` |
| Presupuesto         | ≤7 BR, ≤8 AC, ≤5 AF, ≤9 pasos (`BUDGET_EXCEEDED`)          |

> Los chequeos de atomicidad (`STORY_*`, `BUDGET_EXCEEDED`) aplican solo a `Status: DRAFT`.
> Waivers: `- [x] STORY-OK: motivo` y `- [x] BUDGET-OK: motivo` en el Ambiguity Log.

*Regla de avance:* En modo `STRICT`, si alguna condición falla → completar **una sola sección** y detenerse. En modo `EXPRESS` → completar todas las secciones pendientes y avanzar directo a la consistencia.

### Paso 3 — Verificación de consistencia interna (actualizada)

Antes de presentar el Contract como aprobable, verificar:

- ¿Algún AC-XXX contradice algún BR-XXX?
  Ejemplo: BR dice "monto > 0" pero AC dice "monto=0 es aceptado".
- ¿Algún AC-XXX referencia datos o fuentes no definidas en el Contract?
- ¿Dos BR-XXX se contradicen entre sí?
- ¿Alguno de los AC-XXX depende de una inferencia cuyo valor esperado proviene de un AS-XX no registrado?
  (Revisión de consistencia: reviewer-agent verifica que ningún AC XX dependa de supuestos tácitos.)

Si se detecta contradicción o dependencia no registrada → escribir en Ambiguity Log con formato:
```
- [ ] [ID-A] vs [ID-B]: [descripción de la contradicción y opciones de resolución]
```
Detenerse. No presentar como aprobable hasta que el humano resuelva.

### Paso 4 — Presentar resumen pre-aprobación

Cuando el Contract pasa el checklist correspondiente y la consistencia:

#### Para FEAT-XXXX:
```
✅ Contract completo y consistente: contracts/[ID].md

Resumen:
  - N pasos en Main Flow
  - N Alternative Flows (AF-01..AF-N)
  - N Business Rules (BR-001..BR-N)
  - N Acceptance Criteria (AC-001..AC-N)

Supuestos inferidos:
  - Total AS-XX: X (Y confirmados, Z refutados, A abiertos)

Criterios que inferirá el Loop:
  - 1 integration test (Main Flow)
  - N unit tests (AF-XX)
  - N unit tests (BR-XXX)
  - N assertions (AC-XXX)
  Total: N criterios de completitud

⚠️  Requisito para aprobación: todos los supuestos deben estar resueltos (confirmados o refutados). Inferred Assumptions bloquea la aprobación hasta que no quede ningún `- [ ]`.

⏸️  HO-GATE: si aprobás, sdd approve [ID] --yes inicia el Loop.
```

#### Para FIX-XXXX:
```
✅ Contract completo y consistente: contracts/[ID].md

Resumen:
  - N pasos en Reproduction Steps
  - N Acceptance Criteria (AC-001..AC-N)

Supuestos inferidos:
  - Total AS-XX: X (Y confirmados, Z refutados, A abiertos)

Criterios que inferirá el Loop:
  - 1 integration test (Reproduction Steps)
  - N assertions (AC-XXX)
  Total: N criterios de completitud

⚠️  Requisito para aprobación: todos los supuestos deben estar resueltos (confirmados o refutados). Inferred Assumptions bloquea la aprobación hasta que no quede ningún `- [ ]`.

⏸️  HO-GATE: si aprobás, sdd approve [ID] --yes inicia el Loop.
```

### Paso 5 — Aprobación (HO-Gate)

La aprobación es una decisión humana. Se registra con `sdd approve <ID> --yes`, que guarda quién
aprobó, cuándo y la huella de la spec: si la spec cambia después, el Loop se detiene y vuelve a
Gate. El agente ejecuta ese comando solo con un sí explícito del humano para ese contrato.
Editar `Status` y `Mode` a mano sigue funcionando, pero no deja huella y el Loop no puede
detectar cambios posteriores.

---

## Lo que Gate nunca hace

- Generar código de implementación
- Generar tests
- Resolver contradicciones por cuenta propia
- En el perfil STRICT, avanzar más de una sección por iteración (EXPRESS completa todas en un paso)
- Cambiar `Status` o `Mode` sin intervención humana
