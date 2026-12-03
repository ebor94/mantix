/** sv/validations/comunes.js — piezas Joi que comparten los schemas. */
const Joi = require('joi');

const { diaBogotaISO } = require('../utils/fechas');
const { MOTIVOS_NO_COMPRA } = require('../utils/motivosNoCompra');

/**
 * Día sin hora, como texto 'YYYY-MM-DD', para columnas DATEONLY. Joi.date() lo entrega como
 * medianoche UTC y Sequelize lo escribiría en la hora del servidor (Colombia): el día anterior.
 * Si llega con hora, es el día de Colombia.
 */
const diaISO = Joi.date().iso().custom((valor, { original }) =>
  (/T|\s/.test(String(original)) ? diaBogotaISO(valor) : valor.toISOString().slice(0, 10)));

// Día del mes en que el cliente paga (spec 2026-12-03).
const diaDelMes = Joi.number().integer().min(1).max(31);

// Motivo de no compra (spec 2026-12-03): uno de los códigos. Cuándo se pide lo decide
// motivoNoCompra.service.
// Joi.any() y no Joi.string(): así un valor fuera de la lista da un solo error (any.only) y no
// también string.base/string.empty.
const motivoNoCompra = Joi.any().valid(...MOTIVOS_NO_COMPRA).allow(null);

module.exports = { diaISO, diaDelMes, motivoNoCompra };
