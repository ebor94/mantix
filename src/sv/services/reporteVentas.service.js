/**
 * sv/services/reporteVentas.service.js — ventas de Prenecesidad de un rango para el reporte de
 * ventas (spec 2026-12-11): cada venta no anulada con su cliente, asesor, grupo, fuente, punto,
 * canal, origen y productos. Solo lee, con SQL directo y dos consultas para todo el rango.
 * El permiso, el rango, los grupos y el asesor los decide el controlador. La fuente, el punto, el grupo y
 * la lista son los de hoy del cliente; el asesor es a quien se le cuenta la venta.
 */
const { QueryTypes } = require('sequelize');
const { sequelize } = require('../models');
const { sumaALaMeta } = require('../utils/categoriasMeta');

const TOPE_VENTAS = 3000;

const consultar = (sql, replacements) => sequelize.query(sql, { replacements, type: QueryTypes.SELECT });
const nombreDe = (nombre, apellido) => [nombre, apellido].filter(Boolean).join(' ').trim();
const textoONull = (valor) => {
  const t = String(valor ?? '').trim();
  return t || null;
};

const ventasDelRango = (condiciones, replacements) => consultar(`
    SELECT v.venta_id, DATE_FORMAT(v.venta_fecha, '%Y-%m-%d') AS fecha, v.venta_asesor_id,
           p.prosp_id, p.prosp_grupo_id, p.prosp_lista_id, p.prosp_orden_servicio,
           pe.persona_nombre, pe.persona_apellido,
           u.usr_nombre, u.usr_apellido,
           g.grupo_nombre,
           f.fuente_id, f.fuente_nombre,
           pa.punto_id, pa.punto_nombre,
           l.lista_nombre,
           ge.gest_canal
      FROM sv_crm_ventas v
      JOIN sv_crm_prospectos p             ON p.prosp_id = v.venta_prosp_id
      LEFT JOIN sv_crm_personas pe         ON pe.persona_id = p.prosp_persona_id
      LEFT JOIN sv_org_usuarios u          ON u.usr_id = v.venta_asesor_id
      LEFT JOIN sv_cfg_grupos_trabajo g    ON g.grupo_id = p.prosp_grupo_id
      LEFT JOIN sv_cfg_fuentes_prospecto f ON f.fuente_id = p.prosp_fuente_id
      LEFT JOIN sv_cfg_puntos_atencion pa  ON pa.punto_id = p.prosp_punto_id
      LEFT JOIN sv_crm_listas l            ON l.lista_id = p.prosp_lista_id
      LEFT JOIN sv_crm_gestiones ge        ON ge.gest_id = v.venta_gest_id
     WHERE ${condiciones.join('\n       AND ')}
     ORDER BY v.venta_fecha DESC, v.venta_id DESC
     LIMIT :tope`, replacements);

// Productos de esas ventas, con el nombre y la categoría de hoy del producto.
const itemsDe = (ids) => consultar(`
    SELECT i.vi_venta_id, i.vi_prod_id, i.vi_cantidad, i.vi_precio_unitario,
           pr.prod_nombre, pr.prod_categoria
      FROM sv_crm_ventas_items i
      LEFT JOIN sv_cfg_productos pr ON pr.prod_id = i.vi_prod_id
     WHERE i.vi_venta_id IN (:ids)
     ORDER BY i.vi_venta_id, i.vi_id`, { ids });

// valor = cantidad × precio vendido, como el ejecutado del presupuesto.
function itemDe(x) {
  const categoria = textoONull(x.prod_categoria);
  const cantidad = Number(x.vi_cantidad);
  return {
    prod_id: Number(x.vi_prod_id),
    producto: textoONull(x.prod_nombre) || `Producto ${x.vi_prod_id}`,
    categoria,
    cantidad,
    valor: cantidad * Number(x.vi_precio_unitario),
    suma_meta: sumaALaMeta(categoria)
  };
}

const ventaDe = (x, items) => ({
  venta_id: Number(x.venta_id),
  fecha: x.fecha,
  cliente: {
    prosp_id: Number(x.prosp_id),
    nombre: nombreDe(x.persona_nombre, x.persona_apellido) || null,
    orden: textoONull(x.prosp_orden_servicio)
  },
  asesor: { id: Number(x.venta_asesor_id), nombre: nombreDe(x.usr_nombre, x.usr_apellido) || 'Sin nombre' },
  grupo: { id: Number(x.prosp_grupo_id), nombre: textoONull(x.grupo_nombre) || 'Sin nombre' },
  fuente: x.fuente_id == null ? null : { id: Number(x.fuente_id), nombre: x.fuente_nombre },
  punto: x.punto_id == null ? null : { id: Number(x.punto_id), nombre: x.punto_nombre },
  canal: textoONull(x.gest_canal),
  origen: x.prosp_lista_id
    ? { tipo: 'lista', lista_nombre: textoONull(x.lista_nombre) }
    : { tipo: 'asesor', lista_nombre: null },
  items
});

/**
 * Ventas no anuladas de Prenecesidad con venta_fecha entre desde y hasta (AAAA-MM-DD), de la
 * más reciente a la más antigua. grupos: null = toda el área; si no, solo clientes de esos
 * grupos. asesorId: solo las ventas que se le cuentan a ese asesor (spec 2026-12-22).
 * Con más de TOPE_VENTAS devuelve { demasiados: true }; si no, { ventas }.
 */
async function ventas(cat, { grupos = null, desde, hasta, asesorId = null }) {
  if (grupos && !grupos.length) return { ventas: [] };
  const condiciones = ['v.venta_anulada = 0', 'v.venta_area_id = :areaId', 'v.venta_fecha BETWEEN :desde AND :hasta'];
  if (grupos) condiciones.push('p.prosp_grupo_id IN (:grupos)');
  if (asesorId) condiciones.push('v.venta_asesor_id = :asesorId');
  const filas = await ventasDelRango(condiciones, { areaId: cat.areaId, desde, hasta, grupos, asesorId, tope: TOPE_VENTAS + 1 });
  if (filas.length > TOPE_VENTAS) return { demasiados: true };
  if (!filas.length) return { ventas: [] };

  const porVenta = new Map();
  for (const x of await itemsDe(filas.map((f) => Number(f.venta_id)))) {
    const id = Number(x.vi_venta_id);
    if (!porVenta.has(id)) porVenta.set(id, []);
    porVenta.get(id).push(itemDe(x));
  }
  return { ventas: filas.map((f) => ventaDe(f, porVenta.get(Number(f.venta_id)) || [])) };
}

/** Las ventas de ids, en ese orden; un id que no está en la lista se omite. */
function enOrden(lista, ids) {
  const porId = new Map(lista.map((v) => [v.venta_id, v]));
  return ids.map((id) => porId.get(Number(id))).filter(Boolean);
}

module.exports = { TOPE_VENTAS, ventas, enOrden };
