// ============================================
// Router del módulo Velitas (/api/velitas/v1) · Noche de Velitas
// ============================================
const express = require('express');
const logger = require('../../utils/logger');
const { leerEntorno } = require('../config/entorno');
const { crearBdPerezosa } = require('../db');
const { velitasErrorHandler } = require('../middleware/errorHandler');
const { crearLimites } = require('../middleware/limites');
const { crearRepositorioRegistros } = require('../repositorios/registros');
const { crearServicioFotos } = require('../services/fotos.service');
const { crearServicioRegistro } = require('../services/registrar.service');
const { crearNotificador } = require('../services/notificador');
const { crearServicioCorreo } = require('../services/correo.service');
const { componerRecuerdo } = require('../services/recuerdo.service');
const { crearRouterPublico } = require('./publico.routes');
const { crearRouterPantalla } = require('./pantalla.routes');
const { crearRouterPanel } = require('./panel.routes');
const { crearRouterRecuerdos } = require('./recuerdos.routes');

/**
 * Fábrica inyectable (tests). `bd` = { obtener() }; `obtenerConfig()` devuelve leerEntorno().config.
 */
function crearRouterVelitas({
  bd, obtenerConfig,
  repo = crearRepositorioRegistros(bd),
  fotos = crearServicioFotos({ dir: () => obtenerConfig().fotosPath }),
  notificar = (correo, datos) => crearNotificador(correo).notificar(datos),
  componer = componerRecuerdo,
  servicio = crearServicioRegistro({ repo, fotos, obtenerConfig }),
  correo = crearServicioCorreo({ repo, fotos, obtenerConfig, notificar, componer }),
}) {
  const router = express.Router();
  const limites = crearLimites(obtenerConfig);

  router.use(crearRouterPublico({ obtenerConfig, servicio, limites }));
  router.use('/pantalla', crearRouterPantalla({ repo, fotos, limites }));
  router.use('/recuerdos', crearRouterRecuerdos({ repo, fotos, limites, componer }));
  router.use('/panel', crearRouterPanel({ obtenerConfig, repo, fotos, limites, correo }));

  router.use((req, res) => res.status(404).json({ success: false, motivo: 'NO_ENCONTRADO', message: 'Ruta no encontrada' }));
  router.use(velitasErrorHandler);
  return router;
}

// Producción: el router se construye UNA vez al cargar (express-rate-limit exige crear los limitadores aquí).
// Nada aquí toca la red ni lanza si faltan variables: el pool se crea al primer uso.
const bd = crearBdPerezosa(() => {
  const e = leerEntorno();
  if (!e.ok) throw new Error(`Velitas sin configuración válida: ${e.motivo}`);
  return e.config.db;
});
const real = crearRouterVelitas({ bd, obtenerConfig: () => leerEntorno().config });

// Si la configuración no es válida responde 503 sin tumbar Mantix (se re-evalúa por petición, es barato).
let avisado = false;
function router(req, res, next) {
  const entorno = leerEntorno();
  if (!entorno.ok) {
    if (!avisado) {
      avisado = true;
      logger.error(`velitas deshabilitado: ${entorno.motivo}`);
    }
    return res.status(503).json({
      success: false,
      motivo: 'VELITAS_DESHABILITADO',
      message: 'El registro no está disponible en este momento. Inténtalo más tarde.',
    });
  }
  avisado = false;
  return real(req, res, next);
}

module.exports = { router, crearRouterVelitas, bd };
