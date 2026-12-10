/**
 * sv/services/reportesPrenec.service.js — reportes de Prenecesidad (spec 2026-12-09): clientes
 * nuevos de un rango y clientes descartados en un rango, con lo que necesita cada fila. Solo lee.
 * El permiso lo revisa el controlador: aquí llegan el catálogo, los grupos (null = toda el área)
 * y el rango ya validado. SQL directo con replacements, como reportes.service: en un `where`,
 * Sequelize correría las horas del rango según la zona del servidor.
 */
const { QueryTypes } = require('sequelize');
const { sequelize, SvArea, SvGrupo, SvEstado } = require('../models');
const { AREAS } = require('../config/constants');
const { ESTADO_DESCARTADO, SIN_MOTIVO } = require('../utils/motivosNoCompra');

const consultar = (sql, replacements) => sequelize.query(sql, { replacements, type: QueryTypes.SELECT });
const nombreDe = (nombre, apellido) => [nombre, apellido].filter(Boolean).join(' ').trim();
const donde = (condiciones) => condiciones.join('\n       AND ');

/** Área Prenecesidad y los estados DESCARTADO de sus grupos. */
async function catalogo() {
  const area = await SvArea.findOne({ where: { area_codigo: AREAS.PRENEC }, attributes: ['area_id'] });
  if (!area) throw new Error('Falta configurar el área Prenecesidad');
  const grupos = await SvGrupo.findAll({ where: { grupo_area_id: area.area_id }, attributes: ['grupo_id'] });
  const estados = grupos.length
    ? await SvEstado.findAll({
      where: { estado_codigo: ESTADO_DESCARTADO, estado_grupo_id: grupos.map((g) => g.grupo_id) },
      attributes: ['estado_id']
    })
    : [];
  return { areaId: area.area_id, descartadosIds: estados.map((e) => e.estado_id) };
}

// Clientes activos de Prenecesidad y, si llegan grupos, solo de esos grupos.
function base(grupos) {
  const condiciones = ['p.prosp_area_id = :areaId', 'p.prosp_activo = 1'];
  if (grupos) condiciones.push('p.prosp_grupo_id IN (:grupos)');
  return condiciones;
}

function replacementsDe(cat, { grupos, desde, hasta, asesorId, page, limit }) {
  return {
    areaId: cat.areaId, grupos, asesorId,
    inicio: `${desde} 00:00:00`, fin: `${hasta} 23:59:59`,
    limit, offset: (page - 1) * limit
  };
}

const paginado = ({ desde, hasta, page, limit }, total) => ({ desde, hasta, total, page, limit, hasMore: page * limit < total });
const asesorDe = (a) => ({ usr_id: Number(a.usr_id), nombre: nombreDe(a.usr_nombre, a.usr_apellido), total: Number(a.total) });
const clienteDe = (x) => ({ nombre: nombreDe(x.persona_nombre, x.persona_apellido), telefono: x.persona_telefono_principal || null });
const asesorFila = (x) => (x.usr_id ? { usr_id: Number(x.usr_id), nombre: nombreDe(x.usr_nombre, x.usr_apellido) } : null);

// Cuántas gestiones tiene cada cliente de la página y cuál es la última (mayor gest_id).
// Dos consultas para toda la página, no una por cliente.
async function resumenGestiones(ids) {
  const resumen = new Map();
  if (!ids.length) return resumen;
  const conteos = await consultar(`
    SELECT g.gest_prosp_id AS prosp_id, COUNT(*) AS total, MAX(g.gest_id) AS ultima_id
      FROM sv_crm_gestiones g
     WHERE g.gest_prosp_id IN (:ids)
     GROUP BY g.gest_prosp_id`, { ids });
  if (!conteos.length) return resumen;
  const ultimas = await consultar(`
    SELECT g.gest_id, g.gest_fecha_hora, g.gest_canal, u.usr_nombre, u.usr_apellido, r.resultado_nombre
      FROM sv_crm_gestiones g
      LEFT JOIN sv_org_usuarios u           ON u.usr_id = g.gest_asesor_id
      LEFT JOIN sv_cfg_resultados_gestion r ON r.resultado_id = g.gest_resultado_id
     WHERE g.gest_id IN (:ultimas)`, { ultimas: conteos.map((c) => Number(c.ultima_id)) });
  const porId = new Map(ultimas.map((g) => [Number(g.gest_id), g]));
  for (const c of conteos) {
    const g = porId.get(Number(c.ultima_id));
    resumen.set(Number(c.prosp_id), {
      total: Number(c.total),
      ultima: g ? {
        fecha_hora: g.gest_fecha_hora,
        asesor_nombre: nombreDe(g.usr_nombre, g.usr_apellido) || null,
        resultado_nombre: g.resultado_nombre || null,
        canal: g.gest_canal || null
      } : null
    });
  }
  return resumen;
}

function filaNueva(x, resumen) {
  return {
    prosp_id: Number(x.prosp_id),
    creado_en: x.creado_en,
    cliente: clienteDe(x),
    asesor: asesorFila(x),
    estado: { codigo: x.estado_codigo || null, nombre: x.estado_nombre || null, color: x.estado_color_hex || null },
    origen: x.prosp_lista_id
      ? { tipo: 'lista', lista_nombre: x.lista_nombre || null }
      : { tipo: 'asesor', lista_nombre: null },
    gestiones_total: resumen?.total || 0,
    ultima_gestion: resumen?.ultima || null
  };
}

/** Clientes creados en el rango; origen 'asesor' (sin lista) o 'lista' (de una lista cargada). */
async function nuevos(cat, filtros) {
  const { grupos = null, origen = 'todos', asesorId = null, page = 1, limit = 50 } = filtros;
  const f = { ...filtros, grupos, asesorId, page, limit };
  if (grupos && !grupos.length) return { ...paginado(f, 0), asesores: [], items: [] };

  const condiciones = [...base(grupos), 'p.prosp_created_at BETWEEN :inicio AND :fin'];
  if (origen === 'asesor') condiciones.push('p.prosp_lista_id IS NULL');
  if (origen === 'lista') condiciones.push('p.prosp_lista_id IS NOT NULL');
  // El conteo por asesor no usa el filtro de asesor: muestra el panorama del rango.
  const filtradas = asesorId ? [...condiciones, 'p.prosp_asesor_id = :asesorId'] : condiciones;
  const r = replacementsDe(cat, f);

  const [{ total }] = await consultar(`
    SELECT COUNT(*) AS total
      FROM sv_crm_prospectos p
     WHERE ${donde(filtradas)}`, r);
  const filas = await consultar(`
    SELECT p.prosp_id, p.prosp_created_at AS creado_en, p.prosp_lista_id,
           pe.persona_nombre, pe.persona_apellido, pe.persona_telefono_principal,
           u.usr_id, u.usr_nombre, u.usr_apellido,
           e.estado_codigo, e.estado_nombre, e.estado_color_hex,
           l.lista_nombre
      FROM sv_crm_prospectos p
      LEFT JOIN sv_crm_personas pe        ON pe.persona_id = p.prosp_persona_id
      LEFT JOIN sv_org_usuarios u         ON u.usr_id = p.prosp_asesor_id
      LEFT JOIN sv_cfg_estados_gestion e  ON e.estado_id = p.prosp_estado_id
      LEFT JOIN sv_crm_listas l           ON l.lista_id = p.prosp_lista_id
     WHERE ${donde(filtradas)}
     ORDER BY p.prosp_created_at DESC, p.prosp_id DESC
     LIMIT :limit OFFSET :offset`, r);
  const asesores = await consultar(`
    SELECT u.usr_id, u.usr_nombre, u.usr_apellido, COUNT(*) AS total
      FROM sv_crm_prospectos p
      JOIN sv_org_usuarios u ON u.usr_id = p.prosp_asesor_id
     WHERE ${donde(condiciones)}
     GROUP BY u.usr_id, u.usr_nombre, u.usr_apellido
     ORDER BY u.usr_nombre, u.usr_apellido`, r);
  const resumen = await resumenGestiones(filas.map((x) => Number(x.prosp_id)));

  return {
    ...paginado(f, Number(total)),
    asesores: asesores.map(asesorDe),
    items: filas.map((x) => filaNueva(x, resumen.get(Number(x.prosp_id))))
  };
}

// La gestión del descarte: la última que pasó al cliente a Descartado (mayor gest_id).
// Las cargas del Excel de telemercadeo también la dejan.
const DESDE_DESCARTE = `
      FROM sv_crm_prospectos p
      LEFT JOIN sv_crm_gestiones g ON g.gest_id = (
        SELECT MAX(g2.gest_id) FROM sv_crm_gestiones g2
         WHERE g2.gest_prosp_id = p.prosp_id AND g2.gest_estado_nuevo_id IN (:descartados))`;
// Sin esa gestión, el cliente se creó ya descartado: cuentan su creación y su asesor.
const FECHA_DESCARTE = 'COALESCE(g.gest_fecha_hora, p.prosp_created_at)';
const ASESOR_DESCARTE = 'COALESCE(g.gest_asesor_id, p.prosp_asesor_id)';

const filaDescartada = (x) => ({
  prosp_id: Number(x.prosp_id),
  descartado_en: x.descartado_en,
  cliente: clienteDe(x),
  asesor: asesorFila(x),
  motivo: x.motivo || null,
  observacion: x.observacion || null,
  gest_id: x.gest_id == null ? null : Number(x.gest_id)
});

/** Clientes que hoy siguen descartados y cuyo descarte cayó en el rango. */
async function descartados(cat, filtros) {
  const { grupos = null, motivo = null, asesorId = null, page = 1, limit = 50 } = filtros;
  const f = { ...filtros, grupos, asesorId, page, limit };
  if ((grupos && !grupos.length) || !cat.descartadosIds.length) {
    return { ...paginado(f, 0), asesores: [], motivos: [], items: [] };
  }

  const condiciones = [
    ...base(grupos),
    'p.prosp_estado_id IN (:descartados)',
    `${FECHA_DESCARTE} BETWEEN :inicio AND :fin`
  ];
  // Los conteos por asesor y por motivo no usan esos filtros: muestran el panorama del rango.
  const filtradas = [...condiciones];
  if (asesorId) filtradas.push(`${ASESOR_DESCARTE} = :asesorId`);
  if (motivo === SIN_MOTIVO) filtradas.push('g.gest_motivo_no_compra IS NULL');
  else if (motivo) filtradas.push('g.gest_motivo_no_compra = :motivo');
  const r = { ...replacementsDe(cat, f), descartados: cat.descartadosIds, motivo };

  const [{ total }] = await consultar(`
    SELECT COUNT(*) AS total${DESDE_DESCARTE}
     WHERE ${donde(filtradas)}`, r);
  const filas = await consultar(`
    SELECT p.prosp_id, ${FECHA_DESCARTE} AS descartado_en,
           pe.persona_nombre, pe.persona_apellido, pe.persona_telefono_principal,
           u.usr_id, u.usr_nombre, u.usr_apellido,
           g.gest_id, g.gest_motivo_no_compra AS motivo, g.gest_comentario AS observacion${DESDE_DESCARTE}
      LEFT JOIN sv_crm_personas pe ON pe.persona_id = p.prosp_persona_id
      LEFT JOIN sv_org_usuarios u  ON u.usr_id = ${ASESOR_DESCARTE}
     WHERE ${donde(filtradas)}
     ORDER BY descartado_en DESC, p.prosp_id DESC
     LIMIT :limit OFFSET :offset`, r);
  const asesores = await consultar(`
    SELECT u.usr_id, u.usr_nombre, u.usr_apellido, COUNT(*) AS total${DESDE_DESCARTE}
      JOIN sv_org_usuarios u ON u.usr_id = ${ASESOR_DESCARTE}
     WHERE ${donde(condiciones)}
     GROUP BY u.usr_id, u.usr_nombre, u.usr_apellido
     ORDER BY u.usr_nombre, u.usr_apellido`, r);
  const motivos = await consultar(`
    SELECT g.gest_motivo_no_compra AS codigo, COUNT(*) AS total${DESDE_DESCARTE}
     WHERE ${donde(condiciones)}
     GROUP BY g.gest_motivo_no_compra`, r);

  return {
    ...paginado(f, Number(total)),
    asesores: asesores.map(asesorDe),
    motivos: motivos.map((m) => ({ codigo: m.codigo || null, total: Number(m.total) })),
    items: filas.map(filaDescartada)
  };
}

module.exports = { catalogo, nuevos, descartados, resumenGestiones };
