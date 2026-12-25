-- FIX-0010 BR-005/BR-006: sensores de desarrollo, con el mismo id que publica data-simulator
-- (UUID.nameUUIDFromBytes del codigo). Solo se carga si REGISTRY_SEED_SENSORES lo apunta.
-- Los rangos e histeresis son valores de demo, no umbrales oficiales (AS-01).
-- ON CONFLICT DO NOTHING: nunca modifica un sensor existente (mismo id o mismo codigo).

INSERT INTO sensor (
    id, codigo, nombre, tipo, latitud, longitud, unidad_medida, estado,
    histeresis, frecuencia_reporte_segundos, fecha_instalacion,
    rango_normal_min, rango_normal_max, rango_warning_min, rango_warning_max,
    rango_critical_min, rango_critical_max
) VALUES (
    '8aad850a-7218-307e-a861-450a51a14ed5', 'PARANA-RECONQUISTA', 'Reconquista', 'RIO', -29.15, -59.65, 'METROS', 'ACTIVO',
    0.1, 30, now() AT TIME ZONE 'UTC',
    0, 7.0, 0, 8.0, 0, 9.0
) ON CONFLICT DO NOTHING;

INSERT INTO sensor (
    id, codigo, nombre, tipo, latitud, longitud, unidad_medida, estado,
    histeresis, frecuencia_reporte_segundos, fecha_instalacion,
    rango_normal_min, rango_normal_max, rango_warning_min, rango_warning_max,
    rango_critical_min, rango_critical_max
) VALUES (
    'c0762e51-1386-3093-9652-dbaf5bbb325e', 'PARANA-SANTAFE', 'Puerto de Santa Fe', 'RIO', -31.63, -60.70, 'METROS', 'ACTIVO',
    0.1, 30, now() AT TIME ZONE 'UTC',
    0, 7.0, 0, 8.0, 0, 9.0
) ON CONFLICT DO NOTHING;

INSERT INTO sensor (
    id, codigo, nombre, tipo, latitud, longitud, unidad_medida, estado,
    histeresis, frecuencia_reporte_segundos, fecha_instalacion,
    rango_normal_min, rango_normal_max, rango_warning_min, rango_warning_max,
    rango_critical_min, rango_critical_max
) VALUES (
    'fa9686ec-6c29-39ca-b0c8-bdf31e7eafb6', 'PARANA-ROSARIO', 'Rosario', 'RIO', -32.95, -60.64, 'METROS', 'ACTIVO',
    0.1, 30, now() AT TIME ZONE 'UTC',
    0, 7.0, 0, 8.0, 0, 9.0
) ON CONFLICT DO NOTHING;

INSERT INTO sensor (
    id, codigo, nombre, tipo, latitud, longitud, unidad_medida, estado,
    histeresis, frecuencia_reporte_segundos, fecha_instalacion,
    rango_normal_min, rango_normal_max, rango_warning_min, rango_warning_max,
    rango_critical_min, rango_critical_max
) VALUES (
    '2a96101d-f509-31bd-9aef-d7037c286391', 'SALADO-SANJUSTO', 'San Justo (R.P. 2)', 'RIO', -30.79, -60.59, 'METROS', 'ACTIVO',
    0.1, 30, now() AT TIME ZONE 'UTC',
    0, 11.0, 0, 12.0, 0, 13.0
) ON CONFLICT DO NOTHING;

INSERT INTO sensor (
    id, codigo, nombre, tipo, latitud, longitud, unidad_medida, estado,
    histeresis, frecuencia_reporte_segundos, fecha_instalacion,
    rango_normal_min, rango_normal_max, rango_warning_min, rango_warning_max,
    rango_critical_min, rango_critical_max
) VALUES (
    'e63aa340-473a-3ab7-bd55-933c5b40e4db', 'SALADO-RECREO', 'Recreo (R.P. 70)', 'RIO', -31.65, -60.83, 'METROS', 'ACTIVO',
    0.1, 30, now() AT TIME ZONE 'UTC',
    0, 6.5, 0, 7.5, 0, 8.5
) ON CONFLICT DO NOTHING;

INSERT INTO sensor (
    id, codigo, nombre, tipo, latitud, longitud, unidad_medida, estado,
    histeresis, frecuencia_reporte_segundos, fecha_instalacion,
    rango_normal_min, rango_normal_max, rango_warning_min, rango_warning_max,
    rango_critical_min, rango_critical_max
) VALUES (
    '35842ebe-606f-3b00-8239-a41e12b6a5da', 'SALADO-SANTOTOME', 'Santo Tomé', 'RIO', -31.66, -60.78, 'METROS', 'ACTIVO',
    0.1, 30, now() AT TIME ZONE 'UTC',
    0, 6.5, 0, 7.5, 0, 8.5
) ON CONFLICT DO NOTHING;
