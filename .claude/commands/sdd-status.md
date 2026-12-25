# /sdd-status

## Descripción
Muestra el estado actual de todos los Contracts del proyecto.

## Uso
```
/sdd-status
```

## Comportamiento

1. Ejecutar `sdd status --json` (o la herramienta MCP `sdd_get_status`). El núcleo decide qué
   archivo es un contrato: un README o una nota en `contracts/` no lo es
2. Tomar de cada contrato: ID, título, Status, Mode y progreso del Completion Map
3. Mostrar dashboard agrupado por Status con progreso del mapa

## Output esperado

```
📊 SDD-GL Status

🔴 DRAFT (Gate — esperando revisión)
   └── FEAT-0003: Alta de usuario con verificación de email

🟡 APPROVED (Loop en progreso)
   └── FEAT-0002: Transferencia internacional [8/11 ✅]

🟢 RESOLVED
   └── FEAT-0001: Registrar pago entre cuentas [12/12 ✅]
   └── FIX-0001: Fix validación de monto negativo [4/4 ✅]

Total: 4 contracts | 1 en Gate | 1 en Loop | 2 resueltos
```

## Lo que este comando no hace
- No modifica ningún Contract
- No arranca ningún proceso
- No cambia Status ni Mode
