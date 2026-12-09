/**
 * sv/controllers/reportesPrenec.controller.js — reportes de Prenecesidad (spec 2026-12-09).
 * Los ven los jefes (ROLES_SUPERVISORES) con acceso al área. Quien se limita por grupo
 * (Supervisor, Coordinador, Jefe PAP) ve solo sus grupos; los demás, toda el área. Solo lee.
 */
const reportesPrenec = require('../services/reportesPrenec.service');
const { ok, fail } = require('../utils/response');
const { ERROR_CODES, ROLES_SUPERVISORES } = require('../config/constants');
const { areaIdsAccesibles, grupoIdsAccesibles } = require('../utils/acceso');
const { hoyBogotaISO } = require('../utils/fechas');
const logger = require('../../utils/logger');

const MAX_DIAS = 366;
const DIA_MS = 86400000;

const prohibido = (res, mensaje) => fail(res, 403, ERROR_CODES.FORBIDDEN, mensaje);
const invalido = (res, mensaje) => fail(res, 422, ERROR_CODES.VALIDATION_ERROR, mensaje);

// Días del rango, contando los dos extremos. Las fechas son 'YYYY-MM-DD'.
const diasDelRango = (desde, hasta) => Math.round((Date.parse(hasta) - Date.parse(desde)) / DIA_MS) + 1;

/**
 * Revisa el permiso y el rango. Devuelve { cat, grupos, desde, hasta }, o null si ya respondió.
 * grupos: null = toda el área.
 */
async function preparar(req, res) {
  if (!ROLES_SUPERVISORES.includes(req.user.rol?.rol_codigo)) {
    prohibido(res, 'Solo jefes y supervisores ven los reportes');
    return null;
  }
  // Cada fecha por omisión es hoy en Colombia; la que falte toma el valor de la otra.
  const desde = req.query.desde || req.query.hasta || hoyBogotaISO();
  const hasta = req.query.hasta || req.query.desde || hoyBogotaISO();
  if (desde > hasta) {
    invalido(res, 'La fecha Desde no puede ser mayor que Hasta');
    return null;
  }
  if (diasDelRango(desde, hasta) > MAX_DIAS) {
    invalido(res, 'El rango no puede pasar de 366 días');
    return null;
  }
  const cat = await reportesPrenec.catalogo();
  const areas = areaIdsAccesibles(req.user); // null = todas
  if (areas !== null && !areas.map(Number).includes(Number(cat.areaId))) {
    prohibido(res, 'Fuera de tu área');
    return null;
  }
  const grupos = req.scope?.grupoId
    ? [...new Set([...(grupoIdsAccesibles(req.user) || []), req.scope.grupoId].map(Number))]
    : null;
  return { cat, grupos, desde, hasta };
}

function registrar(tipo, req, p, total) {
  logger.info(`[REPORTE_PRENEC] tipo=${tipo} usr_id=${req.user.usr_id} desde=${p.desde} hasta=${p.hasta} total=${total}`);
}

async function nuevos(req, res, next) {
  try {
    const p = await preparar(req, res);
    if (!p) return;
    const r = await reportesPrenec.nuevos(p.cat, {
      grupos: p.grupos, desde: p.desde, hasta: p.hasta,
      origen: req.query.origen, asesorId: req.query.asesor_id || null,
      page: req.query.page, limit: req.query.limit
    });
    registrar('nuevos', req, p, r.total);
    return ok(res, r);
  } catch (e) {
    return next(e);
  }
}

async function descartados(req, res, next) {
  try {
    const p = await preparar(req, res);
    if (!p) return;
    const r = await reportesPrenec.descartados(p.cat, {
      grupos: p.grupos, desde: p.desde, hasta: p.hasta,
      motivo: req.query.motivo || null, asesorId: req.query.asesor_id || null,
      page: req.query.page, limit: req.query.limit
    });
    registrar('descartados', req, p, r.total);
    return ok(res, r);
  } catch (e) {
    return next(e);
  }
}

module.exports = { nuevos, descartados };
