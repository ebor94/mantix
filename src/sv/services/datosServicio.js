/**
 * sv/services/datosServicio.js
 * Datos del servicio de una orden: plan, exequias, destino final y
 * observaciones. Junta las exequias de Homenajes360 (misma base) con la orden
 * del ERP Karingsoft. Solo lee. Lo usan:
 *   - la pantalla de salas de Prenecesidad: armar (spec 2026-11-30 y 2026-12-09);
 *   - la ficha del prospecto con número de orden: deContrato (spec 2026-12-01);
 *   - atender una sala: personasDe (spec 2026-12-09 y 2026-12-24);
 *   - el reporte de salas de velación: destinosDe (spec 2026-12-10).
 *
 * Si el ERP no responde, la pantalla igual sirve: erp_error lo avisa y las
 * exequias de H360 se entregan. Un error de la base propia sí sube.
 */
const repo = require('./homenajesSala.repo');
const karingsoft = require('../../h360/services/karingsoft.service');
const logger = require('../../utils/logger');

// El tope de 10 s y el aviso son los de todas las lecturas del ERP (sv/utils/conTope).
// Con el tope, el backend siempre contesta antes de que GenFlow se rinda, y no se
// pierden las exequias de H360.
const { conTope, TIEMPO_ERP_MS, ERP_ERROR } = require('../utils/conTope');
const TIPO_EXEQUIA = { EXEQUIA: 'Exequia', CEREMONIA: 'Ceremonia' };

// Cómo lee el ERP cada uso. Salas, la ficha y atender piden el resumen con las
// personas de la orden: el contratante (el titular) y el solicitante (el bloque
// SOLICITANTE), spec 2026-12-24. La etiqueta va en los logs.
const LECTURA_SALAS = {
  etiqueta: '[SALA_SERVICIOS]',
  leer: (contratos) => karingsoft.resumenServicios(contratos, { conPersonas: true })
};
const LECTURA_PROSPECTO = {
  etiqueta: '[PROSPECTO_ORDEN]',
  leer: (contratos) => karingsoft.resumenServicios(contratos, { conPersonas: true })
};
const LECTURA_ATENDER = {
  etiqueta: '[SALA_ATENDER]',
  leer: (contratos) => karingsoft.resumenServicios(contratos, { conPersonas: true })
};
// El reporte de salas solo necesita el destino final y el ser querido: sin contratante.
const LECTURA_REPORTE = {
  etiqueta: '[REPORTE_SALAS]',
  leer: (contratos) => karingsoft.resumenServicios(contratos)
};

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

async function leerErp(contratos, { etiqueta, leer }) {
  if (!contratos.length) return { resumen: {}, error: null };
  if (!karingsoft.configurado()) {
    logger.warn(`${etiqueta} el ERP no está configurado (KS_HOST, KS_DATABASE, KS_USER)`);
    return { resumen: {}, error: ERP_ERROR };
  }
  const inicio = Date.now();
  try {
    const r = await conTope(leer(contratos), TIEMPO_ERP_MS);
    if (!r.aTiempo) {
      logger.error(`${etiqueta} el ERP no respondió en ${TIEMPO_ERP_MS / 1000} s`);
      return { resumen: {}, error: ERP_ERROR };
    }
    logger.info(`${etiqueta} erp n=${contratos.length} ms=${Date.now() - inicio}`);
    return { resumen: r.valor, error: null };
  } catch (err) {
    logger.error(`${etiqueta} no se pudieron leer los datos del ERP: ${err.message}`);
    return { resumen: {}, error: ERP_ERROR };
  }
}

// Los datos del servicio de una orden: los del ERP, y las exequias de H360 o,
// si H360 no tiene ninguna, la exequia del ERP.
function servicioDe(orden, propias) {
  const delErp = orden?.exequia ? [{ origen: 'ERP', tipo: 'Exequia', ...orden.exequia }] : [];
  return {
    tipo_servicio: orden?.tipo_servicio ?? null,
    convenio: orden?.convenio ?? null,
    destino_final: orden?.destino_final ?? null,
    observaciones: orden?.observaciones ?? null,
    exequias: propias.length ? propias : delErp
  };
}

async function armar(homenajes) {
  const asistencias = [...new Set(homenajes.map((h) => h.asistencia_id).filter((id) => id != null))];
  const contratos = [...new Set(homenajes.map((h) => textoONull(h.contrato)).filter(Boolean))];
  const [exequias, erp] = await Promise.all([repo.exequiasDe(asistencias), leerErp(contratos, LECTURA_SALAS)]);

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
    servicios[h.id] = {
      ...servicioDe(orden, exequiasPor.get(h.asistencia_id) || []),
      // Quiénes según el ERP (spec 2026-12-09 y 2026-12-24): el fallecido, el
      // titular (contratante) y el bloque SOLICITANTE.
      ser_querido: orden?.ser_querido ?? null,
      contratante: orden?.contratante ?? null,
      solicitante: orden?.solicitante ?? null
    };
  }
  return { erp_error: erp.error, servicios };
}

// El contacto de la asistencia de H360 (el solicitante) como { nombre, telefono }:
// recortados, el nombre sin espacios repetidos; null si no queda ningún dato.
function solicitanteDe(fila) {
  const nombre = textoONull(String(fila?.nombre_contacto ?? '').replace(/\s+/g, ' '));
  const telefono = textoONull(fila?.telefono_contacto);
  return nombre || telefono ? { nombre, telefono } : null;
}

// El solicitante del ERP cuenta solo si tiene nombre, igual que el contratante: un
// teléfono suelto puede venir de telefono_servicio o telefonos_reclama (spec 2026-12-24).
function conNombre(persona) {
  return persona?.nombre ? persona : null;
}

/**
 * Datos del servicio de la orden que el asesor anotó en el prospecto, con las
 * mismas reglas que las tarjetas de salas, y quiénes (spec 2026-12-24): el ser
 * querido y el contratante (el titular) de la orden en el ERP, y el solicitante:
 * el bloque SOLICITANTE de la orden en el ERP si tiene nombre o, si no, si el ERP
 * no lo tiene con nombre, no responde o no conoce la orden, el contacto de la
 * asistencia en H360. Cada
 * persona sale entera de una sola fuente. `contrato` llega limpio
 * (utils/ordenServicio). `encontrada` dice si el ERP conoce la orden; es null
 * cuando el ERP no respondió.
 */
async function deContrato(contrato) {
  const [exequias, erp, contacto] = await Promise.all([
    repo.asistenciasConContrato(contrato).then((ids) => repo.exequiasDe(ids)),
    leerErp([contrato], LECTURA_PROSPECTO),
    repo.solicitanteDeContrato(contrato)
  ]);
  const orden = erp.resumen[contrato] || null;
  return {
    erp_error: erp.error,
    encontrada: erp.error ? null : !!orden,
    servicio: servicioDe(orden, exequias.map(exequiaH360)),
    ser_querido: orden?.ser_querido ?? null,
    contratante: orden?.contratante ?? null,
    solicitante: conNombre(orden?.solicitante) ?? solicitanteDe(contacto)
  };
}

/**
 * El contratante (el titular) y el solicitante (el bloque SOLICITANTE) de la orden
 * en el ERP, para atender una sala (spec 2026-12-24). Devuelve
 * { contratante, solicitante }, cada uno { nombre, telefono } o null. Nunca lanza:
 * si el ERP no está configurado, falla o pasa el tope, devuelve los dos en null y
 * leerErp deja el motivo en el log. Sin contrato no consulta el ERP.
 */
async function personasDe(contrato) {
  const limpio = textoONull(contrato);
  if (!limpio) return { contratante: null, solicitante: null };
  const erp = await leerErp([limpio], LECTURA_ATENDER);
  const orden = erp.resumen[limpio];
  return { contratante: orden?.contratante ?? null, solicitante: orden?.solicitante ?? null };
}

/**
 * Destino final y ser querido de muchas órdenes, para el reporte de salas de velación
 * (spec 2026-12-10). El ERP admite TOPE_RESUMEN contratos por consulta: se piden en tandas,
 * todas a la vez, cada una con el tope de tiempo de leerErp. Si una falla, las demás igual
 * sirven y erp_error avisa.
 */
async function destinosDe(contratos) {
  const unicos = [...new Set(contratos.map(textoONull).filter(Boolean))];
  const tandas = [];
  for (let i = 0; i < unicos.length; i += karingsoft.TOPE_RESUMEN) {
    tandas.push(unicos.slice(i, i + karingsoft.TOPE_RESUMEN));
  }
  const lecturas = await Promise.all(tandas.map((t) => leerErp(t, LECTURA_REPORTE)));
  const porContrato = {};
  let error = null;
  for (const l of lecturas) {
    if (l.error) error = l.error;
    for (const [contrato, orden] of Object.entries(l.resumen)) {
      porContrato[contrato] = { destino_final: orden?.destino_final ?? null, ser_querido: orden?.ser_querido ?? null };
    }
  }
  return { porContrato, erp_error: error };
}

module.exports = { armar, deContrato, personasDe, destinosDe };
