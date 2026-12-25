# /sdd-fix

## Descripción
Inicia un work item de tipo FIX en SDD-GL.
Gate mínimo: User Story, Reproduction Steps y un AC-001 que defina el comportamiento correcto.

## Uso
```
/sdd-fix "descripción del bug"
```

## Diferencias respecto a /sdd-feature

| Elemento            | FEAT              | FIX                              |
|---------------------|-------------------|----------------------------------|
| User Story          | un solo objetivo  | requerida, sin lint de objetivo único |
| Use Case completo   | requerido         | no requerido                     |
| Reproduction Steps  | no aplica         | al menos 3 pasos                 |
| Alternative Flows   | al menos 1, o "ninguno" | omitir salvo que aplique   |
| Business Rules      | requerido         | solo si el bug es de regla de negocio |
| AC mínimo           | 1 AC-XXX          | 1 AC-XXX                         |
| Pasos de Gate       | múltiples (STRICT) | uno solo (EXPRESS)              |

## Comportamiento

1. **Crear el contrato** con el núcleo, que asigna el ID y la plantilla vigente:
   `sdd new "descripción del bug" --type FIX` (o la herramienta MCP `sdd_create_contract`).
   Si el proyecto numera por área, agregar `--area UI` → `FIX-UI-001`.
   Si no están disponibles → informar `npm install -g sdd-gl` y detenerse. No escribir el
   contrato a mano: la estructura que exige el Gate vive en el núcleo.
2. **Completar** solo lo que surge de la descripción recibida. Registrar cada inferencia como
   `- [ ] AS-XX` en `Inferred Assumptions`.
3. **Notificar** al humano con la ruta y qué revisar.
4. **Detener** — no continuar sin intervención humana.

## Output esperado

```
✅ Contract creado: contracts/FIX-0001.md

📋 Fix rápido — revisá solo:
   - [ ] User Story
   - [ ] Reproduction Steps completos (3 o más)
   - [ ] AC-001: GIVEN [estado bugueado] WHEN [acción] THEN [resultado correcto]
         (debe fallar hoy y pasar después del fix)

🔎 Validá con: sdd validate FIX-0001
⏸️  Cuando estés listo: sdd approve FIX-0001 --yes
```

La aprobación es una decisión humana: el agente ejecuta `sdd approve` solo con un sí
explícito del humano para ese contrato.

## Lo que este comando no hace
- No reproduce el bug por su cuenta
- No busca la causa raíz antes de que el humano apruebe el Contract
- No omite el Gate aunque el fix parezca obvio
