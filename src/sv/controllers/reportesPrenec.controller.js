/**
 * sv/controllers/reportesPrenec.controller.js — reportes de Prenecesidad (spec 2026-12-09).
 * Los ven los jefes (ROLES_SUPERVISORES) con acceso al área. Quien se limita por grupo
 * (Supervisor, Coordinador, Jefe PAP) ve solo sus grupos; los demás, toda el área. Solo lee.
 * Salas de velación (spec 2026-12-10) muestra todos los servicios a todos: los grupos solo
 * deciden quién ve el historial de cada cliente. Su rango llega hasta 92 días.
 * Ventas (spec 2026-12-11): las ventas de los clientes que el usuario ve (sus grupos, o toda
 * el área), con rango hasta 366 días.
 * Un asesor (spec 2026-12-22) ve solo Ventas y su Excel, con las ventas que se le cuentan; su id
 * sale de la sesión. Las demás pestañas le siguen respondiendo 403.
 */
const reportesPrenec = require('../services/reportesPrenec.service');
const reporteSalas = require('../services/reporteSalas.service');
const reporteSalasExcel = require('../services/reporteSalasExcel.service');
const reporteVentas = require('../services/reporteVentas.service');
const reporteVentasExcel = require('../services/reporteVentasExcel.service');
const { filtrarProductos } = require('../services/reporteVentasResumen');
const { ok, fail } = require('../utils/response');
const { ERROR_CODES, ROLES_SUPERVISORES } = require('../config/constants');
const { areaIdsAccesibles, grupoIdsAccesibles } = require('../utils/acceso');
const { hoyBogotaISO } = require('../utils/fechas');
const logger = require('../../utils/logger');

const MAX_DIAS = 366;
const MAX_DIAS_SALAS = 92;
const DIA_MS = 86400000;
const RANGO_SALAS = {
  maxDias: MAX_DIAS_SALAS,
  mensajeRango: `En Salas de velación el rango no puede pasar de ${MAX_DIAS_SALAS} días`
};
const DEMASIADOS = `Hay más de ${reporteSalas.TOPE_FILAS} servicios en el rango; acórtalo`;
const DEMASIADAS_VENTAS = `Hay más de ${reporteVentas.TOPE_VENTAS} ventas en el rango; acórtalo`;
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
// Ventas y su Excel dejan entrar al asesor (spec 2026-12-22).
const CON_ASESOR = { permitirAsesor: true };

const prohibido = (res, mensaje) => fail(res, 403, ERROR_CODES.FORBIDDEN, mensaje);
const invalido = (res, mensaje) => fail(res, 422, ERROR_CODES.VALIDATION_ERROR, mensaje);

// Días del rango, contando los dos extremos. Las fechas son 'YYYY-MM-DD'.
const diasDelRango = (desde, hasta) => Math.round((Date.parse(hasta) - Date.parse(desde)) / DIA_MS) + 1;

/**
 * Revisa el permiso y el rango. Devuelve { cat, grupos, desde, hasta, asesorId }, o null si ya
 * respondió. grupos: null = toda el área. asesorId: el asesor que ve lo suyo (solo con
 * permitirAsesor); null para jefes y supervisores. fuente: de dónde salen las fechas (query o,
 * en el Excel, body).
 */
async function preparar(req, res, {
  fuente = req.query,
  maxDias = MAX_DIAS,
  mensajeRango = `El rango no puede pasar de ${MAX_DIAS} días`,
  permitirAsesor = false
} = {}) {
  // El id del asesor sale de la sesión (svAreaGuard), nunca del pedido.
  const asesorId = permitirAsesor && req.scope?.asesorId ? Number(req.scope.asesorId) : null;
  if (!asesorId && !ROLES_SUPERVISORES.includes(req.user.rol?.rol_codigo)) {
    prohibido(res, 'Solo jefes y supervisores ven los reportes');
    return null;
  }
  // Cada fecha por omisión es hoy en Colombia; la que falte toma el valor de la otra.
  const desde = fuente.desde || fuente.hasta || hoyBogotaISO();
  const hasta = fuente.hasta || fuente.desde || hoyBogotaISO();
  if (desde > hasta) {
    invalido(res, 'La fecha Desde no puede ser mayor que Hasta');
    return null;
  }
  if (diasDelRango(desde, hasta) > maxDias) {
    invalido(res, mensajeRango);
    return null;
  }
  const cat = await reportesPrenec.catalogo();
  const areas = areaIdsAccesibles(req.user); // null = todas
  if (areas !== null && !areas.map(Number).includes(Number(cat.areaId))) {
    prohibido(res, 'Fuera de tu área');
    return null;
  }
  // El asesor no se limita por grupo, solo por asesor.
  const grupos = !asesorId && req.scope?.grupoId
    ? [...new Set([...(grupoIdsAccesibles(req.user) || []), req.scope.grupoId].map(Number))]
    : null;
  return { cat, grupos, desde, hasta, asesorId };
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

async function salas(req, res, next) {
  try {
    const p = await preparar(req, res, RANGO_SALAS);
    if (!p) return;
    const r = await reporteSalas.filas({ desde: p.desde, hasta: p.hasta, grupos: p.grupos });
    if (r.demasiados) return invalido(res, DEMASIADOS);
    registrar('salas', req, p, r.filas.length);
    return ok(res, { desde: p.desde, hasta: p.hasta, erp_error: r.erp_error, total: r.filas.length, filas: r.filas });
  } catch (e) {
    return next(e);
  }
}

// El Excel vuelve a armar las filas del rango y deja las de los ids, en el orden de la pantalla.
async function salasExcel(req, res, next) {
  try {
    const p = await preparar(req, res, { ...RANGO_SALAS, fuente: req.body });
    if (!p) return;
    const r = await reporteSalas.filas({ desde: p.desde, hasta: p.hasta, grupos: p.grupos });
    if (r.demasiados) return invalido(res, DEMASIADOS);
    const filas = reporteSalas.enOrden(r.filas, req.body.ids);
    const buffer = await reporteSalasExcel.escribir({ desde: p.desde, hasta: p.hasta, filas, erpError: r.erp_error });
    registrar('salas_excel', req, p, filas.length);
    res.set({
      'Content-Type': XLSX,
      'Content-Disposition': `attachment; filename="salas-velacion-${p.desde}-a-${p.hasta}.xlsx"`,
      'Content-Length': buffer.length,
      'Cache-Control': 'no-store'
    });
    return res.send(buffer);
  } catch (e) {
    return next(e);
  }
}

async function ventas(req, res, next) {
  try {
    const p = await preparar(req, res, CON_ASESOR);
    if (!p) return;
    const r = await reporteVentas.ventas(p.cat, { grupos: p.grupos, desde: p.desde, hasta: p.hasta, asesorId: p.asesorId });
    if (r.demasiados) return invalido(res, DEMASIADAS_VENTAS);
    registrar('ventas', req, p, r.ventas.length);
    return ok(res, { desde: p.desde, hasta: p.hasta, total: r.ventas.length, ventas: r.ventas });
  } catch (e) {
    return next(e);
  }
}

// El Excel vuelve a leer las ventas del rango, deja las de los ids en el orden de la pantalla y
// aplica el filtro de productos, que cambia los valores. El resumen lo arma el libro.
async function ventasExcel(req, res, next) {
  try {
    const p = await preparar(req, res, { ...CON_ASESOR, fuente: req.body });
    if (!p) return;
    const r = await reporteVentas.ventas(p.cat, { grupos: p.grupos, desde: p.desde, hasta: p.hasta, asesorId: p.asesorId });
    if (r.demasiados) return invalido(res, DEMASIADAS_VENTAS);
    const { ids, agrupar_por: agruparPor, orden_resumen: orden, productos, filtros_texto: filtrosTexto } = req.body;
    const lista = filtrarProductos(reporteVentas.enOrden(r.ventas, ids), productos);
    if (!lista.length) return invalido(res, 'No hay ventas para descargar');
    const buffer = await reporteVentasExcel.escribir({
      desde: p.desde, hasta: p.hasta, ventas: lista, agruparPor, orden, filtrosTexto
    });
    registrar('ventas_excel', req, p, lista.length);
    res.set({
      'Content-Type': XLSX,
      'Content-Disposition': `attachment; filename="ventas-prenec-${p.desde}-a-${p.hasta}.xlsx"`,
      'Content-Length': buffer.length,
      'Cache-Control': 'no-store'
    });
    return res.send(buffer);
  } catch (e) {
    return next(e);
  }
}

module.exports = { nuevos, descartados, salas, salasExcel, ventas, ventasExcel };
