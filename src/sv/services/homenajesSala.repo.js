/**
 * sv/services/homenajesSala.repo.js
 * Lectura (solo SELECT) de los homenajes en sala de Homenajes360, que viven en
 * la misma base. El módulo sv nunca escribe en estas tablas.
 */
const { QueryTypes } = require('sequelize');
const { sequelize } = require('../models');

const ESTADO_FINALIZADO = 'FINALIZADO';
const EXEQUIA_CANCELADA = 'CANCELADA';

// contratante_nombre y contratante_telefono son el contacto de la asistencia: quien
// pidió el servicio en H360. Desde la spec 2026-12-09 GenFlow lo muestra como
// "Solicitante"; el contratante del contrato sale del ERP (datosServicio).
const SELECT_HOMENAJE = `
  SELECT h.id, h.asistencia_id, h.estado, h.created_at AS registrado_at,
         sv.nombre AS sala_nombre, s.nombre AS sede_nombre,
         a.codigo AS asistencia_codigo, a.nombre_ser_querido, a.contrato,
         a.nombre_contacto AS contratante_nombre, a.telefono_contacto AS contratante_telefono
    FROM homenajes_sala h
    LEFT JOIN asistencias a     ON a.id  = h.asistencia_id
    LEFT JOIN salas_velacion sv ON sv.id = h.sala_id
    LEFT JOIN sedes s           ON s.id  = sv.sede_id`;

async function listarEnCurso() {
  return sequelize.query(
    `${SELECT_HOMENAJE}
     WHERE h.estado <> :fin
     ORDER BY h.created_at DESC, h.id DESC
     LIMIT 200`,
    { replacements: { fin: ESTADO_FINALIZADO }, type: QueryTypes.SELECT }
  );
}

async function obtener(id) {
  const filas = await sequelize.query(
    `${SELECT_HOMENAJE} WHERE h.id = :id`,
    { replacements: { id }, type: QueryTypes.SELECT }
  );
  return filas[0] || null;
}

// Exequias de Homenajes360 de esas asistencias, sin las canceladas. La fecha y
// la hora salen como texto desde MySQL: con el typeCast de config/database.js
// un DATE llegaría como Date y se correría de día al serializarse.
async function exequiasDe(asistenciaIds) {
  if (!asistenciaIds.length) return [];
  return sequelize.query(
    `SELECT e.asistencia_id, e.tipo,
            DATE_FORMAT(e.fecha, '%Y-%m-%d') AS fecha,
            TIME_FORMAT(e.hora, '%H:%i')     AS hora,
            e.lugar, e.parroquia
       FROM exequias e
      WHERE e.asistencia_id IN (:ids)
        AND e.estado <> :cancelada
      ORDER BY e.fecha IS NULL, e.fecha, e.hora IS NULL, e.hora, e.id`,
    { replacements: { ids: asistenciaIds, cancelada: EXEQUIA_CANCELADA }, type: QueryTypes.SELECT }
  );
}

// Ids de las asistencias de Homenajes360 con ese contrato (el número de la
// orden del ERP), para las exequias de la ficha del prospecto (spec 2026-12-01).
async function asistenciasConContrato(contrato) {
  const filas = await sequelize.query(
    'SELECT a.id FROM asistencias a WHERE a.contrato = :contrato ORDER BY a.id',
    { replacements: { contrato }, type: QueryTypes.SELECT }
  );
  return filas.map((f) => f.id);
}

// Contacto de la asistencia más reciente de Homenajes360 con ese contrato que tenga
// nombre o teléfono: el solicitante de la tarjeta de la orden en la ficha del cliente
// (spec 2026-12-22). Devuelve la fila o null.
async function solicitanteDeContrato(contrato) {
  const filas = await sequelize.query(
    `SELECT a.nombre_contacto, a.telefono_contacto
       FROM asistencias a
      WHERE a.contrato = :contrato
        AND (TRIM(COALESCE(a.nombre_contacto, '')) <> '' OR TRIM(COALESCE(a.telefono_contacto, '')) <> '')
      ORDER BY a.id DESC
      LIMIT 1`,
    { replacements: { contrato }, type: QueryTypes.SELECT }
  );
  return filas[0] || null;
}

// Servicios que ingresaron a sala en el rango, en curso o terminados, para el reporte de
// salas de velación (spec 2026-12-10). El ingreso sale como texto: con el typeCast de
// config/database.js un DATETIME llegaría como Date y se correría de hora al serializarse.
// Trae a lo sumo `tope` filas; quien llama pide una de más para saber si se pasó.
async function registradosEntre(inicio, fin, tope) {
  return sequelize.query(
    `SELECT h.id,
            DATE_FORMAT(h.created_at, '%Y-%m-%d %H:%i:%s') AS ingreso,
            s.id AS sede_id, s.nombre AS sede_nombre, sv.nombre AS sala_nombre,
            a.contrato, a.nombre_ser_querido
       FROM homenajes_sala h
       LEFT JOIN asistencias a     ON a.id  = h.asistencia_id
       LEFT JOIN salas_velacion sv ON sv.id = h.sala_id
       LEFT JOIN sedes s           ON s.id  = sv.sede_id
      WHERE h.created_at BETWEEN :inicio AND :fin
      ORDER BY h.created_at DESC, h.id DESC
      LIMIT :tope`,
    { replacements: { inicio, fin, tope }, type: QueryTypes.SELECT }
  );
}

function estaEnCurso(fila) {
  return !!fila && fila.estado !== ESTADO_FINALIZADO;
}

module.exports = { listarEnCurso, obtener, exequiasDe, asistenciasConContrato, solicitanteDeContrato, registradosEntre, estaEnCurso };
