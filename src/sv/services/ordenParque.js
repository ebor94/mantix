/**
 * sv/services/ordenParque.js
 * Datos de la orden de parque del ERP que el asesor anota en el cliente
 * (spec 2026-12-16): la orden, el lote o la bóveda, las exhumaciones, la
 * cremación y los responsables. Nunca lanza por el ERP: si no está
 * configurado, falla o pasa el tope, devuelve erp_error y deja el motivo en el
 * log. El log no lleva el número ni datos personales.
 */
const karingsoft = require('../../h360/services/karingsoft.service');
const logger = require('../../utils/logger');
const { conTope, TIEMPO_ERP_MS, ERP_ERROR } = require('../utils/conTope');

const ETIQUETA = '[ORDEN_PARQUE]';

// Sin datos de la orden: no se encontró (encontrada false) o no se pudo leer (erp_error).
const sinDatos = (encontrada, erpError) => ({
  encontrada, erp_error: erpError, orden: null, lotes: [], exhumaciones: [], cremaciones: [], responsables: []
});

async function deNumero(numero) {
  if (!karingsoft.configurado()) {
    logger.warn(`${ETIQUETA} el ERP no está configurado (KS_HOST, KS_DATABASE, KS_USER)`);
    return sinDatos(null, ERP_ERROR);
  }
  const inicio = Date.now();
  try {
    const r = await conTope(karingsoft.ordenParque(numero), TIEMPO_ERP_MS);
    if (!r.aTiempo) {
      logger.error(`${ETIQUETA} el ERP no respondió en ${TIEMPO_ERP_MS / 1000} s`);
      return sinDatos(null, ERP_ERROR);
    }
    logger.info(`${ETIQUETA} erp ms=${Date.now() - inicio}`);
    if (!r.valor.encontrada) return sinDatos(false, null);
    const { orden, lotes, exhumaciones, cremaciones, responsables } = r.valor;
    return { encontrada: true, erp_error: null, orden, lotes, exhumaciones, cremaciones, responsables };
  } catch (err) {
    logger.error(`${ETIQUETA} no se pudieron leer los datos del ERP: ${err.message}`);
    return sinDatos(null, ERP_ERROR);
  }
}

module.exports = { deNumero };
