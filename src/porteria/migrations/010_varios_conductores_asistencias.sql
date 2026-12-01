-- Un vehículo puede llevar varios conductores y, en los motivos de asistencia, varios seres queridos.
-- conductores_adicionales: [{conductor_usuario, conductor_nombre, conductor_documento, conductor_otro}] (el principal sigue en sus columnas).
-- Las asistencias adicionales van en referencia_snapshot ($.asistencias); asistencia_id es la primera.
ALTER TABLE por_eventos ADD COLUMN conductores_adicionales JSON NULL AFTER empresa;

-- La vista de Superset muestra los conductores adicionales y todos los códigos de asistencia.
CREATE OR REPLACE VIEW v_por_movimientos AS
SELECT
  e.id,
  e.registrado_at,
  e.sede_id,
  s.codigo AS sede_codigo,
  s.nombre AS sede_nombre,
  e.sentido,
  e.tipo_vehiculo,
  e.placa,
  v.marca AS vehiculo_marca,
  v.modelo AS vehiculo_modelo,
  e.empresa,
  e.conductor_nombre,
  e.conductor_otro,
  (SELECT GROUP_CONCAT(c.nombre ORDER BY c.n SEPARATOR ', ')
     FROM JSON_TABLE(e.conductores_adicionales, '$[*]' COLUMNS (n FOR ORDINALITY, nombre VARCHAR(150) PATH '$.conductor_nombre')) c
  ) AS conductores_adicionales,
  m.codigo AS motivo_codigo,
  m.nombre AS motivo_nombre,
  e.opcion,
  -- Con varias asistencias, todos sus códigos separados por coma.
  COALESCE(
    (SELECT GROUP_CONCAT(a.codigo ORDER BY a.n SEPARATOR ', ')
       FROM JSON_TABLE(e.referencia_snapshot, '$.asistencias[*]' COLUMNS (n FOR ORDINALITY, codigo VARCHAR(60) PATH '$.codigo')) a),
    JSON_UNQUOTE(JSON_EXTRACT(e.referencia_snapshot, '$.codigo'))
  ) AS referencia_codigo,
  e.referencia_texto,
  JSON_UNQUOTE(JSON_EXTRACT(e.referencia_snapshot, '$.destino')) AS destino,
  e.kilometraje,
  e.inconsistente,
  e.inconsistencia_tipo,
  e.registrado_por,
  e.evento_par_id,
  CASE WHEN e.sentido = 'INGRESO' AND p.id IS NOT NULL
       THEN TIMESTAMPDIFF(MINUTE, p.registrado_at, e.registrado_at) END AS duracion_min,
  CASE WHEN e.sentido = 'INGRESO' AND e.kilometraje IS NOT NULL AND p.kilometraje IS NOT NULL
       THEN e.kilometraje - p.kilometraje END AS km_recorridos
FROM por_eventos e
JOIN por_motivos m ON m.id = e.motivo_id
LEFT JOIN sedes s ON s.id = e.sede_id
LEFT JOIN vehiculos v ON v.id = e.vehiculo_id
LEFT JOIN por_eventos p ON p.id = e.evento_par_id AND p.anulado = 0
WHERE e.anulado = 0;
