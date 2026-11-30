/**
 * sv/services/datosServicio.js
 * Datos del servicio de cada homenaje en sala para la pantalla de salas de
 * Prenecesidad (spec 2026-11-30): plan, exequias, destino final y
 * observaciones. Junta las exequias de Homenajes360 (misma base) con la orden
 * del ERP Karingsoft. Solo lee.
 *
 * Si el ERP no responde, la pantalla igual sirve: erp_error lo avisa y las
 * exequias de H360 se entregan. Un error de la base propia sí sube.
 */
const repo = require('./homenajesSala.repo');
const karingsoft = require('../../h360/services/karingsoft.service');
const logger = require('../../utils/logger');

const ERP_ERROR = 'No se pudieron leer los datos del ERP.';
const TIPO_EXEQUIA = { EXEQUIA: 'Exequia', CEREMONIA: 'Ceremonia' };

function textoONull(valor) {
  const t = String(valor ?? '').trim();
  return t || null;
}

function exequiaH360(e) {
  return {
    origen: 'H360',
    tipo: TIPO_EXEQUIA[e.tipo] || e.tipo,
    fecha: e.fecha || null,
    hora: karingsoft.normalizarHora(e.hora),
    lugar: textoONull(e.parroquia) || textoONull(e.lugar)
  };
}

async function leerErp(contratos) {
  if (!contratos.length) return { resumen: {}, error: null };
  if (!karingsoft.configurado()) {
    logger.warn('[SALA_SERVICIOS] el ERP no está configurado (KS_HOST, KS_DATABASE, KS_USER)');
    return { resumen: {}, error: ERP_ERROR };
  }
  try {
    return { resumen: await karingsoft.resumenServicios(contratos), error: null };
  } catch (err) {
    logger.error('[SALA_SERVICIOS] no se pudieron leer los datos del ERP: ' + err.message);
    return { resumen: {}, error: ERP_ERROR };
  }
}

async function armar(homenajes) {
  const asistencias = [...new Set(homenajes.map((h) => h.asistencia_id).filter((id) => id != null))];
  const contratos = [...new Set(homenajes.map((h) => textoONull(h.contrato)).filter(Boolean))];
  const [exequias, erp] = await Promise.all([repo.exequiasDe(asistencias), leerErp(contratos)]);

  const exequiasPor = new Map();
  for (const e of exequias) {
    const lista = exequiasPor.get(e.asistencia_id) || [];
    lista.push(exequiaH360(e));
    exequiasPor.set(e.asistencia_id, lista);
  }

  const servicios = {};
  for (const h of homenajes) {
    const contrato = textoONull(h.contrato);
    const orden = (contrato && erp.resumen[contrato]) || null;
    const propias = exequiasPor.get(h.asistencia_id) || [];
    const delErp = orden?.exequia ? [{ origen: 'ERP', tipo: 'Exequia', ...orden.exequia }] : [];
    servicios[h.id] = {
      tipo_servicio: orden?.tipo_servicio ?? null,
      convenio: orden?.convenio ?? null,
      destino_final: orden?.destino_final ?? null,
      observaciones: orden?.observaciones ?? null,
      exequias: propias.length ? propias : delErp
    };
  }
  return { erp_error: erp.error, servicios };
}

module.exports = { armar };
