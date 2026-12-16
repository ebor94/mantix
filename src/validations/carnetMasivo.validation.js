const Joi = require('joi');

const filaSchema = Joi.object({
  numeroDocumento: Joi.string().max(30).required(),
  primerNombre:    Joi.string().max(100).required(),
  segundoNombre:   Joi.string().max(100).allow('', null),
  primerApellido:  Joi.string().max(100).required(),
  segundoApellido: Joi.string().max(100).allow('', null),
  nombreEmpresa:   Joi.string().max(150).allow('', null),
  vigenciaDesde:   Joi.string().required(),   // 'YYYY-MM-DD' o año; el server normaliza
  vigenciaHasta:   Joi.string().required(),
  celular:         Joi.string().pattern(/^\d{10}$/).required()
});

const crearEnvioMasivoSchema = Joi.object({
  nombreArchivo: Joi.string().max(255).allow('', null),
  filas: Joi.array().items(filaSchema).min(1).max(5000).required()
});

module.exports = { crearEnvioMasivoSchema };
