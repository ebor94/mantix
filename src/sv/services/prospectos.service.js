/**
 * sv/services/prospectos.service.js
 * CRUD de prospectos + Panel del Día + filtros por scope (área/grupo/asesor).
 */
const { Op, fn, col, literal } = require('sequelize');
const {
  sequelize, SvProspecto, SvProspectoProducto, SvProducto, SvPersona, SvUsuario, SvEstado,
  SvFuente, SvPunto, SvLista, SvGestion, SvResultado, SvEmpresa, SvArea
} = require('../models');
const { aISO, hoyISO, rangoDia } = require('../utils/fechas');
const ventas = require('./ventas.service');
const logger = require('../../utils/logger');
const { registrarCambios, textoProductos } = require('./cambiosDatos.service');
const { AREAS } = require('../config/constants');
const { ESTADO_DESCARTADO } = require('../utils/motivosNoCompra');
const { estadosNoFinales } = require('../utils/estadosNoFinales');

// Datos del prospecto que quedan en el registro de cambios. La próxima gestión no:
// ya deja rastro en las gestiones y cambia con cada agendamiento.
const CAMPOS_REGISTRADOS = ['prosp_prioridad', 'prosp_zona_pap', 'prosp_nota_inicial', 'prosp_punto_id', 'prosp_fuente_id',
                            'prosp_orden_servicio', 'prosp_dia_pago', 'prosp_orden_parque'];

// Punto y fuente se registran con su nombre, no con el id.
const CON_NOMBRE = [
  ['prosp_punto_id',  SvPunto,  'punto_nombre'],
  ['prosp_fuente_id', SvFuente, 'fuente_nombre']
];

async function nombreDe(Modelo, atributo, id, transaction) {
  if (id === undefined || id === null || id === '') return null;
  const fila = await Modelo.findByPk(id, { attributes: [atributo], transaction });
  return fila ? fila[atributo] : String(id);
}

// Productos de interés para comparar: ids ordenados y el principal con '*'.
const firmaProductos = (lista) => lista.map((x) => `${x.prod_id}${x.principal ? '*' : ''}`).sort().join(',');

async function codigosDeProductos(prodIds, transaction) {
  if (!prodIds.length) return new Map();
  const filas = await SvProducto.findAll({
    where: { prod_id: { [Op.in]: prodIds } },
    attributes: ['prod_id', 'prod_codigo'],
    transaction
  });
  return new Map(filas.map((f) => [f.prod_id, f.prod_codigo]));
}

// Construye WHERE base según el scope del usuario
function buildScopeWhere(scope) {
  const w = { prosp_activo: 1 };
  if (scope?.asesorId) w.prosp_asesor_id = scope.asesorId;
  else if (scope?.grupoId) w.prosp_grupo_id = scope.grupoId;
  else if (scope?.areaId)  w.prosp_area_id  = scope.areaId;
  return w;
}

// Para el filtro_rapido del Mis Clientes
function applyFiltroRapido(where, filtro) {
  const hoy = new Date(); hoy.setHours(0, 0, 0, 0);
  // Subquery: estados NO finales (los que aún requieren gestión)
  const noFinales = literal(`(SELECT estado_id FROM sv_cfg_estados_gestion WHERE estado_es_final = 0)`);
  switch (filtro) {
    case 'urgentes':
      where.prosp_prox_gestion_fecha = { [Op.lt]: hoy };
      where.prosp_estado_id = { [Op.in]: noFinales };
      break;
    case 'hoy':
      where.prosp_prox_gestion_fecha = hoy.toISOString().slice(0, 10);
      where.prosp_estado_id = { [Op.in]: noFinales };
      break;
    case 'proximas':
      where.prosp_prox_gestion_fecha = { [Op.gt]: hoy };
      where.prosp_estado_id = { [Op.in]: noFinales };
      break;
    case 'sin_gestion':
      where.prosp_prox_gestion_fecha = { [Op.is]: null };
      where.prosp_estado_id = { [Op.in]: noFinales };
      break;
    case 'cerrados':
      // Cerrados = inactivos por flag o estado final ganado (lo manejamos por estado_es_ganado vía include en query)
      where['$estado.estado_es_ganado$'] = 1;
      break;
  }
}

async function list({ scope, filtros = {}, page = 1, limit = 20 }) {
  const where = buildScopeWhere(scope);
  // Filtros de contexto (área/grupo): el frontend los pasa según la vista activa
  // para que multi-área no mezcle datos de áreas distintas.
  // Estos filtros se intersectan con el scope del usuario (no lo amplían).
  if (filtros.area_id)     where.prosp_area_id     = parseInt(filtros.area_id);
  if (filtros.grupo_id)    where.prosp_grupo_id    = parseInt(filtros.grupo_id);
  if (filtros.estado_id)   where.prosp_estado_id   = parseInt(filtros.estado_id);
  if (filtros.fuente_id)   where.prosp_fuente_id   = parseInt(filtros.fuente_id);
  if (filtros.punto_id)    where.prosp_punto_id    = parseInt(filtros.punto_id);
  if (filtros.lista_id)    where.prosp_lista_id    = parseInt(filtros.lista_id);
  if (filtros.zona_pap)    where.prosp_zona_pap    = filtros.zona_pap;
  if (filtros.subproceso)  where.prosp_subproceso  = filtros.subproceso;   // SVC comercial
  // Filtro por código de estado (más legible que id): ej. "VOLVER", "AFILIADO"
  if (filtros.estado_codigo) where['$estado.estado_codigo$'] = filtros.estado_codigo;
  if (filtros.prox_gestion_fecha) where.prosp_prox_gestion_fecha = filtros.prox_gestion_fecha;
  if (filtros.prox_gestion_mes) {
    const [y, m] = filtros.prox_gestion_mes.split('-').map(Number);
    const inicio = new Date(y, m - 1, 1);
    const fin    = new Date(y, m,     1);
    where.prosp_prox_gestion_fecha = { [Op.gte]: inicio, [Op.lt]: fin };
  }

  if (filtros.q) {
    const q = `%${filtros.q}%`;
    where[Op.or] = [
      { '$persona.persona_nombre$':   { [Op.like]: q } },
      { '$persona.persona_apellido$': { [Op.like]: q } },
      { '$persona.persona_telefono_norm$': { [Op.like]: q.replace(/[\s\-+]/g, '') } },
      { '$persona.persona_email$':    { [Op.like]: q } }
    ];
  }

  if (filtros.filtro_rapido) applyFiltroRapido(where, filtros.filtro_rapido);
  // Solo clientes que aún requieren gestión (spec 2026-12-22): lo pide la agenda de
  // Prenecesidad para listar lo mismo que cuenta su calendario. Va en Op.and para no
  // pisar otro filtro de estado.
  if (filtros.solo_pendientes === true || filtros.solo_pendientes === 'true') {
    where[Op.and] = [...(where[Op.and] || []), { prosp_estado_id: { [Op.in]: estadosNoFinales() } }];
  }

  const offset = (parseInt(page) - 1) * parseInt(limit);

  const { rows, count } = await SvProspecto.findAndCountAll({
    where,
    include: [
      { model: SvPersona, as: 'persona' },
      { model: SvEmpresa, as: 'empresa', attributes: ['empresa_id','empresa_nit','empresa_razon_social','empresa_nombre_comercial','empresa_sector'] },
      { model: SvPersona, as: 'contacto' },
      { model: SvEstado,  as: 'estado' },
      { model: SvUsuario, as: 'asesor', attributes: ['usr_id', 'usr_nombre', 'usr_apellido'] },
      { model: SvFuente,  as: 'fuente', attributes: ['fuente_id', 'fuente_codigo', 'fuente_nombre'] }
    ],
    order: [['prosp_prox_gestion_fecha', 'ASC'], ['prosp_prox_gestion_hora', 'ASC']],
    limit: parseInt(limit),
    offset,
    distinct: true
  });

  return { items: rows, total: count, page: parseInt(page), limit: parseInt(limit) };
}

// Primer y último día del mes de un día 'YYYY-MM-DD'.
function mesDe(dia) {
  const [anio, mes] = dia.split('-').map(Number);
  const ultimo = new Date(Date.UTC(anio, mes, 0)).getUTCDate();
  const mm = String(mes).padStart(2, '0');
  return { desde: `${anio}-${mm}-01`, hasta: `${anio}-${mm}-${String(ultimo).padStart(2, '0')}` };
}

// Contratos del mes con el mismo filtro de las listas (spec 2026-12-14). El asesor y el agente
// SVC ven los suyos en su reporte personal, así que para ellos no se cuentan (null). Si el
// conteo falla, el panel sale igual con null: la tarjeta muestra 0 y el error queda en el log.
async function contratosDelMes(scope, baseWhere, hoy) {
  if (scope?.asesorId) return null;
  try {
    return await ventas.contratosDeProspectos({
      ...mesDe(hoy),
      areaId:     baseWhere.prosp_area_id,
      grupoId:    baseWhere.prosp_grupo_id,
      subproceso: baseWhere.prosp_subproceso
    });
  } catch (e) {
    logger.error(`[panelDia] no se pudieron contar los contratos del mes: ${e.message}`);
    return null;
  }
}

// Panel del día: 4 listas y los contratos del mes, en paralelo
async function panelDia({ scope, fecha, areaId, grupoId, subproceso }) {
  const hoy = aISO(fecha) || hoyISO();
  const { start: diaStart, end: diaEnd } = rangoDia(hoy);
  const baseWhere = buildScopeWhere(scope);
  // Filtro de contexto (área activa) — evita que multi-área mezcle
  if (areaId)     baseWhere.prosp_area_id    = parseInt(areaId);
  if (grupoId)    baseWhere.prosp_grupo_id   = parseInt(grupoId);
  if (subproceso) baseWhere.prosp_subproceso = subproceso;
  const includes = [
    { model: SvPersona, as: 'persona' },
    { model: SvEstado,  as: 'estado' },
    { model: SvUsuario, as: 'asesor', attributes: ['usr_id', 'usr_nombre', 'usr_apellido'] }
  ];
  // "Completados hoy" solo trae gestiones de prospectos del área, el grupo y el subproceso del panel.
  const delPanel = {};
  for (const campo of ['prosp_area_id', 'prosp_grupo_id', 'prosp_subproceso']) {
    if (baseWhere[campo] !== undefined) delPanel[campo] = baseWhere[campo];
  }

  // Subquery: ids de estados FINAL (Contrato firmado, Cerrado, Perdido...). Estos
  // prospectos se excluyen de urgentes/hoy/nuevos porque ya no requieren gestión.
  const estadosNoFinales = literal(`(SELECT estado_id FROM sv_cfg_estados_gestion WHERE estado_es_final = 0)`);

  const [urgentes, hoyItems, nuevos, completadosHoy, contratosMes] = await Promise.all([
    SvProspecto.findAll({
      where: {
        ...baseWhere,
        prosp_prox_gestion_fecha: { [Op.lt]: hoy },
        prosp_estado_id: { [Op.in]: estadosNoFinales }
      },
      include: includes,
      order: [['prosp_prox_gestion_fecha', 'ASC'], ['prosp_prox_gestion_hora', 'ASC']],
      limit: 50
    }),
    SvProspecto.findAll({
      where: {
        ...baseWhere,
        prosp_prox_gestion_fecha: hoy,
        prosp_estado_id: { [Op.in]: estadosNoFinales }
      },
      include: includes,
      order: [['prosp_prox_gestion_hora', 'ASC']],
      limit: 100
    }),
    SvProspecto.findAll({
      where: { ...baseWhere, prosp_estado_id: { [Op.in]: literal(`(SELECT estado_id FROM sv_cfg_estados_gestion WHERE estado_codigo = 'NUEVO')`) } },
      include: includes,
      order: [['prosp_created_at', 'DESC']],
      limit: 50
    }),
    SvGestion.findAll({
      where: {
        ...(scope?.asesorId ? { gest_asesor_id: scope.asesorId } : {}),
        gest_fecha_hora: { [Op.gte]: diaStart, [Op.lte]: diaEnd }
      },
      include: [
        {
          model: SvProspecto, as: 'prospecto', where: delPanel, required: true,
          include: [
            { model: SvPersona, as: 'persona' },
            { model: SvUsuario, as: 'asesor', attributes: ['usr_id', 'usr_nombre', 'usr_apellido'] }
          ]
        },
        { model: SvResultado, as: 'resultado' }
      ],
      order: [['gest_fecha_hora', 'DESC']],
      limit: 50
    }),
    contratosDelMes(scope, baseWhere, hoy)
  ]);

  return { urgentes, hoy: hoyItems, nuevos, completados_hoy: completadosHoy, contratos_mes: contratosMes, fecha: hoy };
}

// Conteo de eventos por día del mes (para colorear dots del MiniCalendar)
// Excluye prospectos en estados FINAL (firmado/cerrado/perdido) — ya no requieren gestión.
async function agendaMes({ scope, anio, mes, areaId }) {
  const baseWhere = buildScopeWhere(scope);
  // Área activa del usuario (multi-área): solo marca los días con citas de esa área.
  if (areaId) baseWhere.prosp_area_id = parseInt(areaId);
  const inicio = new Date(anio, mes - 1, 1);
  const fin    = new Date(anio, mes,     1);
  const estadosNoFinales = literal(`(SELECT estado_id FROM sv_cfg_estados_gestion WHERE estado_es_final = 0)`);
  const rows = await SvProspecto.findAll({
    where: {
      ...baseWhere,
      prosp_prox_gestion_fecha: { [Op.gte]: inicio, [Op.lt]: fin },
      prosp_estado_id: { [Op.in]: estadosNoFinales }
    },
    attributes: [
      'prosp_prox_gestion_fecha',
      [fn('COUNT', col('prosp_id')), 'total'],
      [fn('SUM', literal('CASE WHEN prosp_prox_gestion_fecha < CURDATE() THEN 1 ELSE 0 END')), 'vencidas']
    ],
    group: ['prosp_prox_gestion_fecha'],
    raw: true
  });
  return rows;
}

async function obtenerCompleto(id) {
  return SvProspecto.findByPk(id, {
    include: [
      { model: SvPersona, as: 'persona' },
      { model: SvEmpresa, as: 'empresa' },
      { model: SvPersona, as: 'contacto' },
      { model: SvEstado,  as: 'estado' },
      { model: SvUsuario, as: 'asesor', attributes: ['usr_id', 'usr_nombre', 'usr_apellido', 'usr_email'] },
      { model: SvFuente,  as: 'fuente' },
      { model: SvPunto,   as: 'punto'  },
      { model: SvLista,   as: 'lista', attributes: ['lista_id', 'lista_nombre'] },
      { model: SvProspectoProducto, as: 'productos', include: ['producto'] }
    ]
  });
}

// Solo los campos que decide el alcance (utils/alcanceProspecto). Sin include:
// lo usan endpoints que no devuelven la ficha, como las gestiones.
async function obtenerAlcance(id) {
  return SvProspecto.findByPk(id, {
    attributes: ['prosp_id', 'prosp_asesor_id', 'prosp_grupo_id', 'prosp_area_id']
  });
}

// Lo que necesita GET /prospectos/:id/orden-servicio: los campos del alcance y
// el número de orden. obtenerAlcance no se toca: lo usan gestiones y ventas.
async function obtenerOrdenServicio(id) {
  return SvProspecto.findByPk(id, {
    attributes: ['prosp_id', 'prosp_asesor_id', 'prosp_grupo_id', 'prosp_area_id', 'prosp_orden_servicio']
  });
}

// Lo que necesita GET /prospectos/:id/orden-parque: los campos del alcance y el
// número de la orden de parque (spec 2026-12-16).
async function obtenerOrdenParque(id) {
  return SvProspecto.findByPk(id, {
    attributes: ['prosp_id', 'prosp_asesor_id', 'prosp_grupo_id', 'prosp_area_id', 'prosp_orden_parque']
  });
}

// Intereses sin repetidos ni vacíos; gana la primera aparición. Solo se toman estos
// campos: un precio enviado por el cliente se ignora.
function interesesUnicos(productos) {
  const unicos = new Map();
  for (const p of productos || []) {
    const prodId = Number(p?.prod_id);
    if (!prodId || unicos.has(prodId)) continue;
    unicos.set(prodId, { prod_id: prodId, es_principal: !!p.es_principal, nota: p.nota || null });
  }
  return [...unicos.values()];
}

// Precio de lista vigente de cada producto. Un "por definir", o un producto sin precio o en 0, queda null.
async function preciosVigentes(prodIds, transaction) {
  if (!prodIds.length) return new Map();
  const filas = await SvProducto.findAll({
    where: { prod_id: { [Op.in]: prodIds } },
    attributes: ['prod_id', 'prod_precio_base', 'prod_es_generico'],
    transaction
  });
  return new Map(filas.map((f) => [
    f.prod_id,
    !f.prod_es_generico && Number(f.prod_precio_base) > 0 ? f.prod_precio_base : null
  ]));
}

async function areaEsPrenec(areaId) {
  const area = await SvArea.findByPk(areaId, { attributes: ['area_codigo'] });
  return area?.area_codigo === AREAS.PRENEC;
}

async function crear(payload, asesorId) {
  // Donde se registra la venta, un contrato se cierra con una gestión, no al crear el cliente.
  const estado = await SvEstado.findByPk(payload.prosp_estado_id, { attributes: ['estado_es_ganado', 'estado_codigo'] });
  if (estado?.estado_es_ganado && await ventas.areaRegistraVentas(payload.prosp_area_id)) {
    const e = new Error('Un cliente nuevo no puede quedar cerrado: créalo y cierra el contrato con una gestión');
    e.code = 'VALIDATION_ERROR';
    throw e;
  }
  // En Prenecesidad, descartar pide el motivo de no compra, que se anota con una gestión (spec 2026-12-03).
  if (estado?.estado_codigo === ESTADO_DESCARTADO && await areaEsPrenec(payload.prosp_area_id)) {
    const e = new Error('Un cliente nuevo no puede quedar descartado: créalo y descártalo con una gestión para anotar el motivo');
    e.code = 'VALIDATION_ERROR';
    throw e;
  }

  const t = await sequelize.transaction();
  try {
    const intereses = interesesUnicos(payload.productos); // [{prod_id, es_principal, nota}]
    delete payload.productos;

    const data = {
      prosp_area_id:    payload.prosp_area_id,
      prosp_grupo_id:   payload.prosp_grupo_id,
      prosp_persona_id: payload.prosp_persona_id || null,
      prosp_empresa_id: payload.prosp_empresa_id || null,
      prosp_contacto_empresa_id: payload.prosp_contacto_empresa_id || null,
      prosp_asesor_id:  payload.prosp_asesor_id || asesorId,
      prosp_estado_id:  payload.prosp_estado_id,
      prosp_fuente_id:  payload.prosp_fuente_id || null,
      prosp_punto_id:   payload.prosp_punto_id  || null,
      prosp_lista_id:   payload.prosp_lista_id  || null,
      prosp_prox_gestion_fecha: payload.prosp_prox_gestion_fecha || null,
      prosp_prox_gestion_hora:  payload.prosp_prox_gestion_hora  || null,
      prosp_prioridad:  payload.prosp_prioridad || 3,
      prosp_zona_pap:   payload.prosp_zona_pap || null,
      prosp_subproceso: payload.prosp_subproceso || null,
      prosp_nota_inicial: payload.prosp_nota_inicial || null,
      prosp_orden_servicio: payload.prosp_orden_servicio || null
    };
    const p = await SvProspecto.create(data, { transaction: t });

    const precios = await preciosVigentes(intereses.map((i) => i.prod_id), t);
    for (const i of intereses) {
      await SvProspectoProducto.create({
        pp_prosp_id: p.prosp_id,
        pp_prod_id:  i.prod_id,
        pp_es_principal: i.es_principal ? 1 : 0,
        pp_nota: i.nota,
        pp_precio_ofrecido: precios.get(i.prod_id) ?? null
      }, { transaction: t });
    }
    await t.commit();
    return obtenerCompleto(p.prosp_id);
  } catch (e) {
    await t.rollback();
    throw e;
  }
}

async function actualizar(id, payload, usrId) {
  // Solo campos editables vía PUT (no usar para cambiar estado — eso va por gestiones)
  const editables = ['prosp_prox_gestion_fecha', 'prosp_prox_gestion_hora', 'prosp_prioridad',
                     'prosp_zona_pap', 'prosp_nota_inicial', 'prosp_punto_id', 'prosp_fuente_id',
                     'prosp_orden_servicio', 'prosp_dia_pago', 'prosp_orden_parque'];
  const data = {};
  for (const k of editables) if (payload[k] !== undefined) data[k] = payload[k];
  // Borrar un número de orden (de salas o de parque) lo deja en null, no en texto vacío.
  if (data.prosp_orden_servicio === '') data.prosp_orden_servicio = null;
  if (data.prosp_orden_parque === '') data.prosp_orden_parque = null;

  const t = await sequelize.transaction();
  try {
    const p = await SvProspecto.findByPk(id, { transaction: t, lock: true });
    if (!p) { const e = new Error('Prospecto no encontrado'); e.code = 'NOT_FOUND'; throw e; }

    const antes = Object.fromEntries(CAMPOS_REGISTRADOS.map((k) => [k, p[k]]));
    const despues = { ...antes };
    for (const k of CAMPOS_REGISTRADOS) if (data[k] !== undefined) despues[k] = data[k];

    await p.update(data, { transaction: t });

    for (const [campo, Modelo, atributo] of CON_NOMBRE) {
      if (String(antes[campo] ?? '') === String(despues[campo] ?? '')) continue;
      antes[campo] = await nombreDe(Modelo, atributo, antes[campo], t);
      despues[campo] = await nombreDe(Modelo, atributo, despues[campo], t);
    }
    await registrarCambios({
      entidad: 'prospecto', entidadId: id, usrId, campos: CAMPOS_REGISTRADOS, antes, despues, transaction: t
    });
    await t.commit();
  } catch (e) {
    await t.rollback();
    throw e;
  }
  return obtenerCompleto(id);
}

/**
 * Reemplaza la lista de productos de interés de un prospecto.
 * payload.productos = [{ prod_id, es_principal, nota }]
 *
 * Los que siguen conservan su fila (y con ella el precio ofrecido y la fecha): solo
 * cambian principal y nota. Los que se quitan se borran; los nuevos toman el precio de hoy.
 */
async function actualizarProductos(prospId, productos = [], usrId) {
  const p = await SvProspecto.findByPk(prospId);
  if (!p) { const e = new Error('Prospecto no encontrado'); e.code = 'NOT_FOUND'; throw e; }

  const intereses = interesesUnicos(productos);

  // Validar: máximo 1 principal
  if (intereses.filter((i) => i.es_principal).length > 1) {
    const e = new Error('Solo puede haber un producto principal'); e.code = 'VALIDATION_ERROR'; throw e;
  }

  const t = await sequelize.transaction();
  try {
    const actuales = await SvProspectoProducto.findAll({ where: { pp_prosp_id: prospId }, transaction: t, lock: true });
    const porProducto = new Map(actuales.map((a) => [a.pp_prod_id, a]));
    const pedidos = new Set(intereses.map((i) => i.prod_id));

    const quitar = actuales.filter((a) => !pedidos.has(a.pp_prod_id)).map((a) => a.pp_id);
    if (quitar.length) {
      await SvProspectoProducto.destroy({ where: { pp_id: { [Op.in]: quitar } }, transaction: t });
    }

    const nuevos = intereses.filter((i) => !porProducto.has(i.prod_id));
    const precios = await preciosVigentes(nuevos.map((i) => i.prod_id), t);

    for (const i of intereses) {
      const datos = { pp_es_principal: i.es_principal ? 1 : 0, pp_nota: i.nota };
      const actual = porProducto.get(i.prod_id);
      if (actual) {
        await actual.update(datos, { transaction: t });
      } else {
        await SvProspectoProducto.create({
          pp_prosp_id: prospId,
          pp_prod_id: i.prod_id,
          ...datos,
          pp_precio_ofrecido: precios.get(i.prod_id) ?? null
        }, { transaction: t });
      }
    }

    // Registro de cambios: solo si cambió el conjunto de productos o el principal.
    const antesLista = actuales.map((a) => ({ prod_id: a.pp_prod_id, principal: !!a.pp_es_principal }));
    const despuesLista = intereses.map((i) => ({ prod_id: i.prod_id, principal: !!i.es_principal }));
    if (firmaProductos(antesLista) !== firmaProductos(despuesLista)) {
      const ids = [...new Set([...antesLista, ...despuesLista].map((x) => x.prod_id))];
      const codigos = await codigosDeProductos(ids, t);
      const comoTexto = (lista) => textoProductos(lista.map((x) => ({
        codigo: codigos.get(x.prod_id) ?? String(x.prod_id), principal: x.principal
      })));
      await registrarCambios({
        entidad: 'prospecto', entidadId: prospId, usrId, campos: ['productos'],
        antes: { productos: comoTexto(antesLista) }, despues: { productos: comoTexto(despuesLista) },
        transaction: t
      });
    }
    await t.commit();
  } catch (e) {
    await t.rollback();
    throw e;
  }
  return obtenerCompleto(prospId);
}

async function reasignar(id, nuevoAsesorId, { actorId = null, motivo = '' } = {}) {
  const p = await SvProspecto.findByPk(id);
  if (!p) { const e = new Error('Prospecto no encontrado'); e.code = 'NOT_FOUND'; throw e; }
  const asesorAnterior = p.prosp_asesor_id;

  const t = await sequelize.transaction();
  try {
    await p.update({ prosp_asesor_id: nuevoAsesorId }, { transaction: t });
    // Gestión inmutable como traza de auditoría (mismo patrón que reasignación masiva)
    await SvGestion.create({
      gest_prosp_id:   p.prosp_id,
      gest_asesor_id:  actorId,
      gest_canal:      'sistema',
      gest_comentario: `[Reasignación] de asesor #${asesorAnterior ?? '—'} a #${nuevoAsesorId}` +
                       (motivo ? `. Motivo: ${motivo}` : '')
    }, { transaction: t });
    await t.commit();
  } catch (e) {
    await t.rollback();
    throw e;
  }
  return obtenerCompleto(id);
}

/**
 * Conteo de prospectos activos por asesor (para vista de reasignación).
 * Si se pasa areaId o grupoId, filtra por ese alcance.
 */
async function prospectosPorAsesor({ areaId = null, grupoId = null } = {}) {
  const where = { prosp_activo: 1, prosp_asesor_id: { [Op.ne]: null } };
  if (areaId)  where.prosp_area_id  = parseInt(areaId);
  if (grupoId) where.prosp_grupo_id = parseInt(grupoId);

  const rows = await SvProspecto.findAll({
    where,
    attributes: [
      'prosp_asesor_id',
      [require('sequelize').fn('COUNT', require('sequelize').col('prosp_id')), 'total']
    ],
    group: ['prosp_asesor_id'],
    raw: true
  });

  // Enriquecer con datos del asesor
  const ids = rows.map(r => r.prosp_asesor_id);
  if (!ids.length) return [];
  const usuarios = await SvUsuario.findAll({
    where: { usr_id: ids },
    attributes: ['usr_id', 'usr_nombre', 'usr_apellido', 'usr_email', 'usr_area_id', 'usr_grupo_id', 'usr_activo']
  });
  const mapU = new Map(usuarios.map(u => [u.usr_id, u]));

  return rows.map(r => ({
    asesor:        mapU.get(r.prosp_asesor_id) || null,
    asesor_id:     r.prosp_asesor_id,
    total_activos: parseInt(r.total)
  })).sort((a, b) => b.total_activos - a.total_activos);
}

/**
 * Reasignación masiva de TODOS los prospectos activos de un asesor origen
 * hacia uno o más asesores destino (round-robin o todo a uno).
 *
 * payload = {
 *   asesor_origen_id (required),
 *   asesor_destino_id (opcional — si null, requiere asesores_destino[])
 *   asesores_destino (opcional [int] — distribución round-robin)
 *   solo_estados_no_finales (default true) — no reasigna ganados/perdidos
 *   motivo (string) — se registra como gestión "Reasignación masiva: motivo"
 *   area_id / grupo_id (opcional) — filtra qué prospectos del origen mover
 * }
 *
 * Retorna: { reasignados, distribucion: { asesor_id: count }, prospectos_no_reasignados }
 */
async function reasignacionMasiva(payload, usuarioActorId) {
  const {
    asesor_origen_id,
    asesor_destino_id = null,
    asesores_destino = [],
    solo_estados_no_finales = true,
    motivo = 'Reasignación masiva',
    area_id = null,
    grupo_id = null
  } = payload;

  if (!asesor_origen_id) {
    const e = new Error('asesor_origen_id requerido'); e.code = 'VALIDATION_ERROR'; throw e;
  }

  // Construir lista efectiva de destinos
  const destinos = asesor_destino_id ? [asesor_destino_id] : asesores_destino;
  if (!destinos.length) {
    const e = new Error('Debe indicar asesor_destino_id o asesores_destino[]'); e.code = 'VALIDATION_ERROR'; throw e;
  }

  // Validar que los destinos no incluyan al origen
  if (destinos.includes(asesor_origen_id)) {
    const e = new Error('El asesor destino no puede ser el mismo que el origen'); e.code = 'VALIDATION_ERROR'; throw e;
  }

  // Buscar prospectos del origen
  const where = { prosp_activo: 1, prosp_asesor_id: asesor_origen_id };
  if (area_id)  where.prosp_area_id  = parseInt(area_id);
  if (grupo_id) where.prosp_grupo_id = parseInt(grupo_id);

  const include = solo_estados_no_finales
    ? [{ model: SvEstado, as: 'estado', where: { estado_es_final: 0 }, required: true, attributes: ['estado_id', 'estado_es_final'] }]
    : [{ model: SvEstado, as: 'estado', attributes: ['estado_id', 'estado_es_final'] }];

  const prospectos = await SvProspecto.findAll({ where, include });
  if (!prospectos.length) {
    return { reasignados: 0, distribucion: {}, prospectos_no_reasignados: 0 };
  }

  // Distribución round-robin
  const distribucion = {};
  destinos.forEach(d => distribucion[d] = 0);

  let i = 0;
  const t = await sequelize.transaction();
  try {
    for (const p of prospectos) {
      const destino = destinos[i % destinos.length];
      await p.update({ prosp_asesor_id: destino }, { transaction: t });
      // Insertar gestión inmutable como traza
      await SvGestion.create({
        gest_prosp_id:    p.prosp_id,
        gest_asesor_id:   usuarioActorId,
        gest_canal:       'sistema',
        gest_comentario:  `[Reasignación masiva] de asesor #${asesor_origen_id} a asesor #${destino}. Motivo: ${motivo}`
      }, { transaction: t });
      distribucion[destino] += 1;
      i += 1;
    }
    await t.commit();
  } catch (e) {
    await t.rollback();
    throw e;
  }

  return {
    reasignados: prospectos.length,
    distribucion,
    prospectos_no_reasignados: 0
  };
}

/**
 * Lista prospectos SIN asesor asignado (cola de distribución para supervisor).
 */
async function sinAsignar({ areaId, grupoId, scope, page = 1, limit = 50 }) {
  const where = { prosp_activo: 1, prosp_asesor_id: null };
  if (areaId)  where.prosp_area_id  = parseInt(areaId);
  if (grupoId) where.prosp_grupo_id = parseInt(grupoId);

  const offset = (parseInt(page) - 1) * parseInt(limit);
  const { rows, count } = await SvProspecto.findAndCountAll({
    where,
    include: [
      { model: SvPersona, as: 'persona' },
      { model: SvEstado,  as: 'estado' },
      { model: SvFuente,  as: 'fuente', attributes: ['fuente_id', 'fuente_codigo', 'fuente_nombre'] },
      { model: SvArea,    as: 'area',   attributes: ['area_id', 'area_codigo', 'area_nombre', 'area_color_hex'] }
    ],
    order: [['prosp_created_at', 'ASC']],   // los más antiguos primero (FIFO)
    limit: parseInt(limit), offset
  });
  return { items: rows, total: count, page: parseInt(page), limit: parseInt(limit) };
}

/**
 * Cuenta prospectos sin asignar por área (para badges).
 */
async function contadorSinAsignar(areaId) {
  return SvProspecto.count({
    where: {
      prosp_activo: 1,
      prosp_asesor_id: null,
      ...(areaId ? { prosp_area_id: parseInt(areaId) } : {})
    }
  });
}

module.exports = {
  list, panelDia, agendaMes, obtenerCompleto, obtenerAlcance, obtenerOrdenServicio, obtenerOrdenParque, crear, actualizar, actualizarProductos,
  reasignar, reasignacionMasiva, prospectosPorAsesor,
  sinAsignar, contadorSinAsignar, buildScopeWhere
};
