/**
 * sv/services/reporteSalas.service.js — reporte de salas de velación de Prenecesidad
 * (spec 2026-12-10): cada servicio que ingresó a sala en el rango, si se gestionó, su destino
 * final y las ventas que se le cuentan. Solo lee. El permiso y el rango los revisa el
 * controlador. Pocas consultas para todo el rango, nunca una por fila.
 */
const { QueryTypes } = require('sequelize');
const { sequelize } = require('../models');
const repo = require('./homenajesSala.repo');
const datosServicio = require('./datosServicio');
const { resumenGestiones } = require('./reportesPrenec.service');

const TOPE_FILAS = 2000;

const consultar = (sql, replacements) => sequelize.query(sql, { replacements, type: QueryTypes.SELECT });
const nombreDe = (nombre, apellido) => [nombre, apellido].filter(Boolean).join(' ').trim();
const textoONull = (valor) => {
  const t = String(valor ?? '').trim();
  return t || null;
};

// Cliente vinculado a cada servicio ("Atender"), con quien atendió, su grupo y su estado.
const vinculosDe = (ids) => consultar(`
    SELECT sc.sc_homenaje_sala_id, sc.sc_prosp_id, p.prosp_grupo_id,
           pe.persona_nombre, pe.persona_apellido,
           ua.usr_nombre AS atendio_nombre, ua.usr_apellido AS atendio_apellido,
           e.estado_nombre, e.estado_color_hex
      FROM sv_crm_salas_contratantes sc
      JOIN sv_crm_prospectos p           ON p.prosp_id = sc.sc_prosp_id
      LEFT JOIN sv_crm_personas pe       ON pe.persona_id = p.prosp_persona_id
      LEFT JOIN sv_org_usuarios ua       ON ua.usr_id = sc.sc_usr_id
      LEFT JOIN sv_cfg_estados_gestion e ON e.estado_id = p.prosp_estado_id
     WHERE sc.sc_homenaje_sala_id IN (:ids)`, { ids });

// Visitas en sala de esos servicios, de la primera a la última.
const visitasDe = (ids) => consultar(`
    SELECT g.gest_homenaje_sala_id, g.gest_asesor_id, u.usr_nombre, u.usr_apellido
      FROM sv_crm_gestiones g
      LEFT JOIN sv_org_usuarios u ON u.usr_id = g.gest_asesor_id
     WHERE g.gest_homenaje_sala_id IN (:ids)
     ORDER BY g.gest_fecha_hora, g.gest_id`, { ids });

// Todos los servicios de esos clientes, también los de fuera del rango, para repartir las ventas.
const serviciosDeClientes = (prospIds) => consultar(`
    SELECT sc.sc_prosp_id, h.id,
           DATE_FORMAT(h.created_at, '%Y-%m-%d %H:%i:%s') AS ingreso
      FROM sv_crm_salas_contratantes sc
      JOIN homenajes_sala h ON h.id = sc.sc_homenaje_sala_id
     WHERE sc.sc_prosp_id IN (:prospIds)
       AND h.created_at IS NOT NULL`, { prospIds });

// Ventas activas de esos clientes.
const ventasDe = (prospIds) => consultar(`
    SELECT v.venta_prosp_id, DATE_FORMAT(v.venta_fecha, '%Y-%m-%d') AS venta_fecha, v.venta_total
      FROM sv_crm_ventas v
     WHERE v.venta_prosp_id IN (:prospIds)
       AND v.venta_anulada = 0`, { prospIds });

/**
 * Cada venta va al servicio del cliente con el ingreso más reciente que no sea posterior a la
 * venta (se compara el día). Empate de día: el ingreso más tardío y luego el id mayor.
 * Devuelve Map<homenaje_sala_id, { cantidad, total }>.
 */
function repartirVentas(servicios, ventas) {
  const porCliente = new Map();
  for (const s of servicios) {
    if (!s.ingreso) continue; // sin fecha de ingreso no puede recibir ventas
    const clave = Number(s.sc_prosp_id);
    const lista = porCliente.get(clave) || [];
    lista.push({ id: Number(s.id), ingreso: s.ingreso });
    porCliente.set(clave, lista);
  }
  // Del más reciente al más antiguo: el primero que no es posterior a la venta es el suyo.
  for (const lista of porCliente.values()) {
    lista.sort((a, b) => (a.ingreso === b.ingreso ? b.id - a.id : (a.ingreso < b.ingreso ? 1 : -1)));
  }
  const suma = new Map();
  for (const v of ventas) {
    const lista = porCliente.get(Number(v.venta_prosp_id)) || [];
    const destino = lista.find((s) => s.ingreso.slice(0, 10) <= v.venta_fecha);
    if (!destino) continue;
    const actual = suma.get(destino.id) || { cantidad: 0, total: 0 };
    actual.cantidad += 1;
    actual.total = Math.round((actual.total + Number(v.venta_total)) * 100) / 100;
    suma.set(destino.id, actual);
  }
  return suma;
}

// Por servicio: cuántas visitas y los asesores sin repetir, en el orden de su primera visita.
function agruparVisitas(visitas) {
  const por = new Map();
  for (const g of visitas) {
    const id = Number(g.gest_homenaje_sala_id);
    const v = por.get(id) || { total: 0, asesores: new Map() };
    v.total += 1;
    if (g.gest_asesor_id != null && !v.asesores.has(Number(g.gest_asesor_id))) {
      v.asesores.set(Number(g.gest_asesor_id), nombreDe(g.usr_nombre, g.usr_apellido));
    }
    por.set(id, v);
  }
  return por;
}

function asesoresDe(visita, vinculo) {
  if (visita) return [...visita.asesores.values()].filter(Boolean);
  const atendio = vinculo ? nombreDe(vinculo.atendio_nombre, vinculo.atendio_apellido) : '';
  return atendio ? [atendio] : [];
}

function filaDe(s, { vinculo, visita, orden, ventas, ultima, grupos }) {
  return {
    homenaje_sala_id: Number(s.id),
    ingreso: s.ingreso,
    sede: s.sede_id == null ? null : { id: Number(s.sede_id), nombre: s.sede_nombre || null },
    sala: s.sala_nombre || null,
    ser_querido: orden?.ser_querido || textoONull(s.nombre_ser_querido),
    contrato: textoONull(s.contrato),
    destino_final: orden?.destino_final || null,
    gestion: visita ? 'con_visita' : (vinculo ? 'atendido' : 'sin_gestion'),
    visitas: visita ? visita.total : 0,
    asesores: asesoresDe(visita, vinculo),
    cliente: vinculo ? {
      prosp_id: Number(vinculo.sc_prosp_id),
      nombre: nombreDe(vinculo.persona_nombre, vinculo.persona_apellido) || null,
      ver_gestiones: grupos === null || grupos.includes(Number(vinculo.prosp_grupo_id))
    } : null,
    ultimo_resultado: vinculo ? (ultima?.resultado_nombre || null) : null,
    estado: vinculo?.estado_nombre ? { nombre: vinculo.estado_nombre, color: vinculo.estado_color_hex || null } : null,
    ventas: ventas || { cantidad: 0, total: 0 }
  };
}

/**
 * Filas del reporte, del ingreso más reciente al más antiguo. grupos: los del usuario
 * (null = toda el área); solo deciden cliente.ver_gestiones. Con más de TOPE_FILAS
 * servicios devuelve { demasiados: true }.
 */
async function filas({ desde, hasta, grupos }) {
  const servicios = await repo.registradosEntre(`${desde} 00:00:00`, `${hasta} 23:59:59`, TOPE_FILAS + 1);
  if (servicios.length > TOPE_FILAS) return { demasiados: true };
  if (!servicios.length) return { erp_error: null, filas: [] };

  const ids = servicios.map((s) => Number(s.id));
  // El ERP puede tardar hasta su tope (10 s) y GenFlow espera 15 s: se lanza primero y corre en
  // paralelo con las consultas a la base, para no sumar su espera a la de la segunda ronda.
  const erpP = datosServicio.destinosDe(servicios.map((s) => s.contrato));
  const [vinculos, visitas] = await Promise.all([vinculosDe(ids), visitasDe(ids)]);
  const prospIds = [...new Set(vinculos.map((v) => Number(v.sc_prosp_id)))];
  const [deClientes, ventas, resumen] = prospIds.length
    ? await Promise.all([serviciosDeClientes(prospIds), ventasDe(prospIds), resumenGestiones(prospIds)])
    : [[], [], new Map()];
  const erp = await erpP;

  const vinculoPor = new Map(vinculos.map((v) => [Number(v.sc_homenaje_sala_id), v]));
  const visitasPor = agruparVisitas(visitas);
  const ventasPor = repartirVentas(deClientes, ventas);

  return {
    erp_error: erp.erp_error,
    filas: servicios.map((s) => {
      const id = Number(s.id);
      const vinculo = vinculoPor.get(id);
      const contrato = textoONull(s.contrato);
      return filaDe(s, {
        vinculo,
        visita: visitasPor.get(id),
        orden: contrato ? erp.porContrato[contrato] : null,
        ventas: ventasPor.get(id),
        ultima: vinculo ? resumen.get(Number(vinculo.sc_prosp_id))?.ultima : null,
        grupos
      });
    })
  };
}

/** Las filas de esos ids, en el orden de los ids; un id que no está se omite. */
function enOrden(lista, ids) {
  const porId = new Map(lista.map((f) => [f.homenaje_sala_id, f]));
  return ids.map((id) => porId.get(Number(id))).filter(Boolean);
}

module.exports = { TOPE_FILAS, filas, enOrden };
