/**
 * sv/services/motivoNoCompra.service.js — motivo de no compra (spec 2026-12-03).
 * Se pide solo al pasar un cliente de Prenecesidad al estado DESCARTADO, y con «Otro»
 * el comentario es obligatorio. Corre dentro de la transacción de la gestión: si la
 * regla no se cumple, no queda nada. Los errores llevan code y los responde svErrorHandler.
 */
const { SvProspecto, SvArea } = require('../models');
const { AREAS } = require('../config/constants');
const { ESTADO_DESCARTADO, MOTIVO_OTRO } = require('../utils/motivosNoCompra');

const invalida = (mensaje) => Object.assign(new Error(mensaje), { code: 'VALIDATION_ERROR' });

async function esDePrenec(prospId, transaction) {
  const prospecto = await SvProspecto.findByPk(prospId, { transaction });
  if (!prospecto) return false;
  const area = await SvArea.findByPk(prospecto.prosp_area_id, { attributes: ['area_codigo'], transaction });
  return area?.area_codigo === AREAS.PRENEC;
}

/**
 * Devuelve el motivo que se guarda en la gestión, o null si no aplica.
 * Solo consulta la base cuando la gestión descarta o trae un motivo.
 */
async function motivoDeLaGestion({ motivo, comentario, estadoNuevo, prospId, transaction }) {
  const descarta = estadoNuevo?.estado_codigo === ESTADO_DESCARTADO;
  if (!descarta && !motivo) return null;
  const aplica = descarta && await esDePrenec(prospId, transaction);
  if (!aplica) {
    if (motivo) throw invalida('El motivo de no compra solo se registra al descartar un cliente de Prenecesidad');
    return null;
  }
  if (!motivo) throw invalida('Escoge el motivo de no compra. Si no ves ese campo, recarga GenFlow');
  if (motivo === MOTIVO_OTRO && !String(comentario ?? '').trim()) {
    throw invalida('Con «Otro», escribe el motivo en el comentario');
  }
  return motivo;
}

module.exports = { motivoDeLaGestion };
