/**
 * sv/controllers/prospectos.controller.js
 */
const prospectos = require('../services/prospectos.service');
const { ok, created, fail } = require('../utils/response');
const { ERROR_CODES, ROLES, ROLES_SUPERVISORES } = require('../config/constants');
const { grupoIdsAccesibles, areaIdsAccesibles } = require('../utils/acceso');
const { fueraDeAlcance } = require('../utils/alcanceProspecto');
const { ordenServicioValida } = require('../utils/ordenServicio');
const datosServicio = require('../services/datosServicio');
const ordenParqueErp = require('../services/ordenParque');
const logger = require('../../utils/logger');

// Supervisor+ puede filtrar por un asesor específico vía ?asesor_id=.
// Los ASESOR / AGENTE_SVC ya tienen scope.asesorId forzado al propio usr_id
// desde svAreaGuard, así que aunque pasen el param el helper lo ignora.
// Alias por compatibilidad — apunta al set canónico ROLES_SUPERVISORES.
const ROLES_FILTRO_ASESOR = ROLES_SUPERVISORES;
function aplicarFiltroAsesor(req, scope) {
  if (!req.query.asesor_id) return scope;
  if (!ROLES_FILTRO_ASESOR.includes(req.user.rol?.rol_codigo)) return scope;
  return { ...scope, asesorId: parseInt(req.query.asesor_id) };
}

async function list(req, res) {
  const scope = aplicarFiltroAsesor(req, req.scope);
  const r = await prospectos.list({
    scope,
    filtros: req.query,
    page:    req.query.page,
    limit:   req.query.limit
  });
  return ok(res, r);
}

async function panelDia(req, res) {
  const scope = aplicarFiltroAsesor(req, { ...req.scope });
  const r = await prospectos.panelDia({
    scope,
    fecha:      req.query.fecha,
    areaId:     req.query.area_id,
    grupoId:    req.query.grupo_id,
    subproceso: req.query.subproceso
  });
  return ok(res, r);
}

async function agendaMes(req, res) {
  const areaId = req.query.area_id;
  // El filtro reemplaza al del alcance: quien se limita solo por área (ADMIN_AREA) pide solo las suyas.
  const s = req.scope;
  if (areaId && s.areaId && !s.grupoId && !s.asesorId
      && !areaIdsAccesibles(req.user).map(Number).includes(Number(areaId))) {
    return fail(res, 403, ERROR_CODES.FORBIDDEN, 'Área fuera de tu alcance');
  }
  const r = await prospectos.agendaMes({
    scope: req.scope,
    anio: parseInt(req.query.anio),
    mes:  parseInt(req.query.mes),
    areaId
  });
  return ok(res, r);
}

async function getOne(req, res, next) {
  try {
    const p = await prospectos.obtenerCompleto(parseInt(req.params.id));
    if (!p) return fail(res, 404, ERROR_CODES.NOT_FOUND, 'Prospecto no encontrado');

    // Regla única de alcance (asesor / grupo / área), ver utils/alcanceProspecto.
    const motivo = fueraDeAlcance(req.user, req.scope, p);
    if (motivo) return fail(res, 403, ERROR_CODES.FORBIDDEN, motivo);

    return ok(res, p);
  } catch (e) {
    return next(e);
  }
}

// Solo cifras: parseInt acepta '12abc' y Number acepta '1e3' o ' 40'.
const idDe = (req) => {
  const id = /^\d{1,10}$/.test(req.params.id) ? Number(req.params.id) : 0;
  return id > 0 ? id : null;
};

// GET /prospectos/:id/orden-servicio — datos de la orden del ERP que el asesor
// anotó en el prospecto (spec 2026-12-01). Mismo alcance que la ficha. Solo lee.
async function ordenServicio(req, res, next) {
  try {
    const id = idDe(req);
    const p = id ? await prospectos.obtenerOrdenServicio(id) : null;
    if (!p) return fail(res, 404, ERROR_CODES.NOT_FOUND, 'Prospecto no encontrado');

    const motivo = fueraDeAlcance(req.user, req.scope, p);
    if (motivo) return fail(res, 403, ERROR_CODES.FORBIDDEN, motivo);

    const contrato = ordenServicioValida(p.prosp_orden_servicio);
    if (!contrato) {
      return ok(res, { contrato: null, encontrada: null, erp_error: null, servicio: null, ser_querido: null, contratante: null, solicitante: null });
    }
    const datos = await datosServicio.deContrato(contrato);
    // Deja rastro de quién consultó los datos de una orden del ERP (solo identificadores).
    logger.info(`[PROSPECTO_ORDEN] prosp_id=${p.prosp_id} usr_id=${req.user.usr_id} encontrada=${datos.encontrada}`);
    return ok(res, { contrato, ...datos });
  } catch (e) {
    return next(e);
  }
}

// Respuesta sin número de orden de parque (o con uno que no sirve): no se consulta el ERP.
const SIN_ORDEN_PARQUE = Object.freeze({
  numero: null, encontrada: null, erp_error: null, orden: null,
  lotes: [], exhumaciones: [], cremaciones: [], responsables: []
});

// GET /prospectos/:id/orden-parque — datos de la orden de parque del ERP que el
// asesor anotó en el cliente (spec 2026-12-16). Mismo alcance que la ficha. Solo lee.
async function ordenParque(req, res, next) {
  try {
    const id = idDe(req);
    const p = id ? await prospectos.obtenerOrdenParque(id) : null;
    if (!p) return fail(res, 404, ERROR_CODES.NOT_FOUND, 'Prospecto no encontrado');

    const motivo = fueraDeAlcance(req.user, req.scope, p);
    if (motivo) return fail(res, 403, ERROR_CODES.FORBIDDEN, motivo);

    // Mismo criterio que la orden de salas: hasta 20 caracteres y sin espacios; el cero no se toca.
    const numero = ordenServicioValida(p.prosp_orden_parque);
    if (!numero) return ok(res, { ...SIN_ORDEN_PARQUE });
    const datos = await ordenParqueErp.deNumero(numero);
    // Deja rastro de quién consultó una orden de parque del ERP (solo identificadores).
    logger.info(`[PROSPECTO_ORDEN_PARQUE] prosp_id=${p.prosp_id} usr_id=${req.user.usr_id} encontrada=${datos.encontrada}`);
    return ok(res, { numero, ...datos });
  } catch (e) {
    return next(e);
  }
}

async function create(req, res) {
  // ASESOR solo puede crear para sí mismo; respeta grupo enviado si está en su scope
  // (acceso cruzado EMP↔PAP), si no usa el grupo principal.
  if (req.user.rol?.rol_codigo === ROLES.ASESOR) {
    req.body.prosp_asesor_id = req.user.usr_id;
    const gruposOk      = grupoIdsAccesibles(req.user);
    const grupoPedido   = parseInt(req.body.prosp_grupo_id);
    if (gruposOk && grupoPedido && gruposOk.includes(grupoPedido)) {
      const { SvGrupo } = require('../models');
      const g = await SvGrupo.findByPk(grupoPedido);
      if (g) {
        req.body.prosp_grupo_id = g.grupo_id;
        req.body.prosp_area_id  = g.grupo_area_id;
      }
    } else {
      req.body.prosp_area_id  = req.user.usr_area_id;
      req.body.prosp_grupo_id = req.user.usr_grupo_id;
    }
  }
  const p = await prospectos.crear(req.body, req.user.usr_id);
  return created(res, p);
}

// PUT /prospectos/:id — datos comerciales y próxima gestión. Regla única de alcance.
async function update(req, res, next) {
  try {
    const id = parseInt(req.params.id);
    const alcance = await prospectos.obtenerAlcance(id);
    if (!alcance) return fail(res, 404, ERROR_CODES.NOT_FOUND, 'Prospecto no encontrado');
    const motivo = fueraDeAlcance(req.user, req.scope, alcance);
    if (motivo) return fail(res, 403, ERROR_CODES.FORBIDDEN, motivo);

    const actualizado = await prospectos.actualizar(id, req.body, req.user.usr_id);
    return ok(res, actualizado);
  } catch (e) {
    if (e.code === 'NOT_FOUND') return fail(res, 404, ERROR_CODES.NOT_FOUND, e.message);
    return next(e);
  }
}

// PUT /prospectos/:id/productos — reemplaza la lista de productos de interés. Regla única de alcance.
async function actualizarProductos(req, res, next) {
  try {
    const id = parseInt(req.params.id);
    const alcance = await prospectos.obtenerAlcance(id);
    if (!alcance) return fail(res, 404, ERROR_CODES.NOT_FOUND, 'Prospecto no encontrado');
    const motivo = fueraDeAlcance(req.user, req.scope, alcance);
    if (motivo) return fail(res, 403, ERROR_CODES.FORBIDDEN, motivo);

    const r = await prospectos.actualizarProductos(id, req.body.productos || [], req.user.usr_id);
    return ok(res, r);
  } catch (err) {
    if (err.code === 'NOT_FOUND')        return fail(res, 404, ERROR_CODES.NOT_FOUND, err.message);
    if (err.code === 'VALIDATION_ERROR') return fail(res, 422, ERROR_CODES.VALIDATION_ERROR, err.message);
    return next(err);
  }
}

async function reasignar(req, res) {
  // Solo SUPERVISOR+ puede reasignar
  const c = req.user.rol?.rol_codigo;
  if (!ROLES_SUPERVISORES.includes(c)) {
    return fail(res, 403, ERROR_CODES.FORBIDDEN, 'Solo SUPERVISOR o superior pueden reasignar');
  }

  const prospId        = parseInt(req.params.id);
  const nuevoAsesorId  = parseInt(req.body.nuevo_asesor_id);
  const motivo         = (req.body.motivo || '').toString().slice(0, 250);

  // 1. Cargar prospecto y verificar acceso por grupo (respeta multi-grupo del supervisor)
  const p = await prospectos.obtenerCompleto(prospId);
  if (!p) return fail(res, 404, ERROR_CODES.NOT_FOUND, 'Prospecto no encontrado');

  const gruposOk = grupoIdsAccesibles(req.user); // null = SUPER_ADMIN (acceso total)
  if (gruposOk !== null && !gruposOk.includes(p.prosp_grupo_id)) {
    return fail(res, 403, ERROR_CODES.FORBIDDEN, 'Fuera de tu grupo');
  }

  // 2. Verificar asesor destino: existe, activo y pertenece al mismo grupo del prospecto
  const { SvUsuario } = require('../models');
  const destino = await SvUsuario.findByPk(nuevoAsesorId);
  if (!destino || !destino.usr_activo) {
    return fail(res, 400, ERROR_CODES.VALIDATION_ERROR, 'Asesor destino inválido o inactivo');
  }
  if (destino.usr_grupo_id !== p.prosp_grupo_id) {
    return fail(res, 400, ERROR_CODES.VALIDATION_ERROR, 'El asesor destino no pertenece al grupo del prospecto');
  }
  if (p.prosp_asesor_id === nuevoAsesorId) {
    return fail(res, 400, ERROR_CODES.VALIDATION_ERROR, 'El prospecto ya está asignado a ese asesor');
  }

  const r = await prospectos.reasignar(prospId, nuevoAsesorId, { actorId: req.user.usr_id, motivo });
  return ok(res, r);
}

// GET /prospectos/por-asesor?area_id=&grupo_id= — conteo por asesor para vista reasignación
async function porAsesor(req, res) {
  const c = req.user.rol?.rol_codigo;
  if (!ROLES_SUPERVISORES.includes(c)) {
    return fail(res, 403, ERROR_CODES.FORBIDDEN, 'Solo SUPERVISOR o superior puede consultar');
  }
  const r = await prospectos.prospectosPorAsesor({
    areaId:  req.query.area_id,
    grupoId: req.query.grupo_id
  });
  return ok(res, r);
}

// POST /prospectos/reasignacion-masiva — reasigna todos los prospectos de un asesor (vacaciones, retiro)
async function reasignacionMasiva(req, res) {
  const c = req.user.rol?.rol_codigo;
  if (!ROLES_SUPERVISORES.includes(c)) {
    return fail(res, 403, ERROR_CODES.FORBIDDEN, 'Solo SUPERVISOR o superior puede reasignar masivamente');
  }
  try {
    const r = await prospectos.reasignacionMasiva(req.body, req.user.usr_id);
    return ok(res, r);
  } catch (err) {
    if (err.code === 'VALIDATION_ERROR') return fail(res, 422, ERROR_CODES.VALIDATION_ERROR, err.message);
    throw err;
  }
}

// GET /prospectos/sin-asignar?area_id=4&grupo_id=4 — cola del supervisor
async function sinAsignar(req, res) {
  const c = req.user.rol?.rol_codigo;
  if (!ROLES_SUPERVISORES.includes(c)) {
    return fail(res, 403, ERROR_CODES.FORBIDDEN, 'Solo SUPERVISOR o superior puede ver la cola sin asignar');
  }
  const r = await prospectos.sinAsignar({
    areaId:  req.query.area_id,
    grupoId: req.query.grupo_id,
    scope:   req.scope,
    page:    req.query.page,
    limit:   req.query.limit
  });
  return ok(res, r);
}

// GET /prospectos/sin-asignar/count?area_id=4 — badge count
async function sinAsignarCount(req, res) {
  const total = await prospectos.contadorSinAsignar(req.query.area_id);
  return ok(res, { total });
}

// PATCH /prospectos/:id/asignar — body { asesor_id } — asignar a agente (idem reasignar pero semánticamente para sin-asignar)
async function asignar(req, res) {
  const c = req.user.rol?.rol_codigo;
  if (!ROLES_SUPERVISORES.includes(c)) {
    return fail(res, 403, ERROR_CODES.FORBIDDEN, 'Solo SUPERVISOR o superior puede asignar');
  }
  const r = await prospectos.reasignar(parseInt(req.params.id), parseInt(req.body.asesor_id));
  return ok(res, r);
}

module.exports = {
  list, panelDia, agendaMes, getOne, ordenServicio, ordenParque, create, update, actualizarProductos,
  reasignar, porAsesor, reasignacionMasiva,
  sinAsignar, sinAsignarCount, asignar
};
