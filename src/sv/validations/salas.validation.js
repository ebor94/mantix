// sv/validations/salas.validation.js — schemas Joi planos (validate llama schema.validate).
const Joi = require('joi');
const { diaISO, motivoNoCompra } = require('./comunes');
const ventas = require('./ventas.validation');

const atender = Joi.object({
  nombre:   Joi.string().trim().max(100).allow('', null),
  telefono: Joi.string().trim().max(40).allow('', null),
  origen:   Joi.string().valid('ERP', 'ERP_SOLICITANTE', 'H360')   // a quién mostró la pantalla; ver salas.service.atender
});

const visita = Joi.object({
  gest_resultado_id:    Joi.number().integer().positive().required(),
  gest_estado_nuevo_id: Joi.number().integer().positive().allow(null),
  gest_comentario:      Joi.string().allow('', null),
  gest_motivo_no_compra: motivoNoCompra,   // al descartar en Prenecesidad; ver motivoNoCompra.service
  gest_prox_fecha:      diaISO.allow(null),
  gest_prox_hora:       Joi.string().pattern(/^\d{2}:\d{2}(:\d{2})?$/).allow(null, ''),
  venta:                ventas.venta   // solo al cerrar el contrato; ver ventas.service
});

// Página del historial del cliente de una sala (GET /homenajes/:id/gestiones).
const gestiones = Joi.object({
  page:  Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(50).default(20)
});

module.exports = { atender, visita, gestiones };
