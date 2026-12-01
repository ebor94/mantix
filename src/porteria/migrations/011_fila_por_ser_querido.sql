-- Varios Seres Queridos en un mismo vehículo: una fila de por_eventos por cada uno (cada fila con su
-- asistencia_id), enlazadas por grupo_id = id de la primera fila del grupo. Un evento suelto: grupo_id NULL.
ALTER TABLE por_eventos
  ADD COLUMN grupo_id INT NULL AFTER evento_par_id,
  ADD KEY ix_por_eventos_grupo (grupo_id),
  ADD KEY ix_por_eventos_asistencia (asistencia_id);

-- datos: los registros guardados desde la 010 con la lista en referencia_snapshot.$.asistencias se parten
-- en una fila por Ser Querido. La primera conserva su fila (y su clave_cliente); las demás se insertan como
-- copia con su propia asistencia. Idempotente: al terminar ningún snapshot conserva la lista.
INSERT INTO por_eventos (
  sede_id, sentido, tipo_vehiculo, placa, vehiculo_id, vehiculo_externo_id,
  conductor_usuario, conductor_nombre, conductor_documento, conductor_otro, empresa, conductores_adicionales,
  motivo_id, asistencia_id, exequia_id, referencia_texto, referencia_snapshot, opcion, evento_par_id, grupo_id,
  kilometraje, observaciones, inconsistente, inconsistencia_tipo, registrado_at, registrado_por,
  corregido_at, corregido_por, anulado, anulado_por, anulado_at, anulado_motivo
)
SELECT
  e.sede_id, e.sentido, e.tipo_vehiculo, e.placa, e.vehiculo_id, e.vehiculo_externo_id,
  e.conductor_usuario, e.conductor_nombre, e.conductor_documento, e.conductor_otro, e.empresa, e.conductores_adicionales,
  e.motivo_id, a.id, e.exequia_id, e.referencia_texto,
  JSON_OBJECT('tipo', 'ASISTENCIA', 'codigo', a.codigo, 'nombre_ser_querido', a.nombre, 'contrato', a.contrato),
  e.opcion, e.evento_par_id, e.id,
  e.kilometraje, e.observaciones, e.inconsistente, e.inconsistencia_tipo, e.registrado_at, e.registrado_por,
  e.corregido_at, e.corregido_por, e.anulado, e.anulado_por, e.anulado_at, e.anulado_motivo
FROM por_eventos e,
  JSON_TABLE(e.referencia_snapshot, '$.asistencias[*]' COLUMNS (
    n FOR ORDINALITY,
    id INT PATH '$.id',
    codigo VARCHAR(60) PATH '$.codigo',
    nombre VARCHAR(255) PATH '$.nombre_ser_querido',
    contrato VARCHAR(60) PATH '$.contrato'
  )) a
WHERE a.n > 1
ORDER BY e.id, a.n;

UPDATE por_eventos
   SET grupo_id = id, referencia_snapshot = JSON_REMOVE(referencia_snapshot, '$.asistencias')
 WHERE JSON_CONTAINS_PATH(referencia_snapshot, 'one', '$.asistencias');
