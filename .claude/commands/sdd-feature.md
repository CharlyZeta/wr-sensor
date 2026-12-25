# /sdd-feature

## Descripción
Inicia un work item de tipo FEAT en SDD-GL.
Crea el Contract en DRAFT, entra en modo Gate y espera revisión humana.

## Uso
```
/sdd-feature "descripción breve de la feature"
```

## Comportamiento

1. **Crear el contrato** con el núcleo, que asigna el ID y la plantilla vigente:
   `sdd new "descripción" --type FEAT` (o la herramienta MCP `sdd_create_contract`).
   Si el proyecto numera por área, agregar `--area UI` → `FEAT-UI-001`.
   Si no están disponibles → informar `npm install -g sdd-gl` y detenerse. No escribir el
   contrato a mano: la estructura que exige el Gate vive en el núcleo.
2. **Completar** solo lo que se infiere de la descripción: `Intent`, `User Story` (un solo
   objetivo) y un `Main Flow` básico de 3 pasos. Registrar cada inferencia como `- [ ] AS-XX`
   en `Inferred Assumptions`.
3. **Notificar** al humano con la ruta del Contract y las secciones pendientes.
4. **Detener** — no continuar sin intervención humana.

## Output esperado

```
✅ Contract creado: contracts/FEAT-0001.md

📋 Revisá y completá antes de aprobar:
   - [ ] User Story (un solo objetivo)
   - [ ] Alternative Flows (al menos 1, o "ninguno")
   - [ ] Business Rules (BR-XXX como invariante verificable)
   - [ ] Acceptance Criteria (AC-XXX en formato GIVEN/WHEN/THEN)
   - [ ] Inferred Assumptions (confirmar o refutar cada AS-XX)

🔎 Validá con: sdd validate FEAT-0001
⏸️  Cuando estés listo: sdd approve FEAT-0001 --yes
```

La aprobación es una decisión humana: el agente ejecuta `sdd approve` solo con un sí
explícito del humano para ese contrato.

## Lo que este comando no hace
- No genera código
- No completa el Contract por su cuenta más allá de lo inferido de la descripción
- No avanza a Loop
- No cambia Status ni Mode
