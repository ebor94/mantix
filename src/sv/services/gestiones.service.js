/**
 * sv/services/gestiones.service.js
 * Crear gestión INMUTABLE + actualizar prospecto en una transacción atómica.
 * Historial con paginación (lazy load).
 */
const { Op, fn, col, literal } = require('sequelize');
const {
  sequelize, SvGestion, SvProspecto, SvResultado, SvEstado, SvUsuario, SvArea, SvGestionFirma
} = require('../models');
const { rangoDia } = require('../utils/fechas');
const { AREAS } = require('../config/constants');
const recuperacionAuto = require('./recuperacionAuto.service');
const ventas = require('./ventas.service');
const motivoNoCompra = require('./motivoNoCompra.service');
const logger = require('../../utils/logger');

async function crear(payload, asesorId) {
  const t = await sequelize.transaction();
  let gest;
  let recuperacionGenerada = null;
  try {
    // El estado nuevo se lee antes de crear la gestión: decide si lleva motivo de no compra.
    const estadoNuevoAdvance = payload.gest_estado_nuevo_id
      ? await SvEstado.findByPk(payload.gest_estado_nuevo_id, { transaction: t })
      : null;
    // Motivo de no compra (spec 2026-12-03): solo al descartar en Prenecesidad. Si la regla
    // no se cumple, lanza VALIDATION_ERROR y la transacción se revierte.
    const motivo = await motivoNoCompra.motivoDeLaGestion({
      motivo: payload.gest_motivo_no_compra || null,
      comentario: payload.gest_comentario,
      estadoNuevo: estadoNuevoAdvance,
      prospId: payload.gest_prosp_id,
      transaction: t
    });

    gest = await SvGestion.create({
      gest_prosp_id:        payload.gest_prosp_id,
      gest_asesor_id:       asesorId, // siempre quien registra; el payload no decide el autor
      gest_resultado_id:    payload.gest_resultado_id || null,
      gest_estado_nuevo_id: payload.gest_estado_nuevo_id || null,
      gest_canal:           payload.gest_canal || 'llamada',
      gest_comentario:      payload.gest_comentario || null,
      gest_duracion_seg:    payload.gest_duracion_seg || null,
      gest_prox_fecha:      payload.gest_prox_fecha || null,
      gest_prox_hora:       payload.gest_prox_hora  || null,
      gest_ubicacion_lat:   payload.gest_ubicacion_lat || null,
      gest_ubicacion_lng:   payload.gest_ubicacion_lng || null,
      gest_homenaje_sala_id: payload.gest_homenaje_sala_id || null,
      gest_motivo_no_compra: motivo,
      gest_fecha_hora:      payload.gest_fecha_hora || new Date()
    }, { transaction: t });

    // Firma del cliente (visita presencial): misma transacción que la gestión; si falla, no queda ninguna.
    if (payload.firma) {
      await SvGestionFirma.create({
        gf_gest_id: gest.gest_id,
        gf_imagen:  payload.firma.imagen,
        gf_nombre:  payload.firma.nombre
      }, { transaction: t });
    }

    // Actualizar prospecto si hay nuevo estado o nueva fecha
    const prospUpdate = {};
    if (payload.gest_estado_nuevo_id) {
      prospUpdate.prosp_estado_id = payload.gest_estado_nuevo_id;
      // Motivo actual del cliente: el de este descarte, o ninguno si pasa a otro estado.
      prospUpdate.prosp_motivo_no_compra = motivo;
    }
    if (payload.gest_prox_fecha) {
      // La cita se reemplaza completa: sin hora nueva, no se conserva la vieja
      prospUpdate.prosp_prox_gestion_fecha = payload.gest_prox_fecha;
      prospUpdate.prosp_prox_gestion_hora  = payload.gest_prox_hora || null;
    } else if (payload.gest_prox_hora) {
      prospUpdate.prosp_prox_gestion_hora  = payload.gest_prox_hora;
    }

    // Si el cambio es a un estado FINAL (firmado/cerrado/perdido), ajustar la próxima gestión
    // para que no aparezca colgada en el calendario / urgentes futuros.
    //   - Si había una fecha agendada en el FUTURO → reemplazar por la fecha de firma (hoy)
    //   - La hora se elimina (ya no aplica como pendiente)
    if (estadoNuevoAdvance?.estado_es_final) {
      const prospActual = await SvProspecto.findByPk(payload.gest_prosp_id, { transaction: t });
      const fechaFirma = require('../utils/fechas').diaBogotaISO(payload.gest_fecha_hora || new Date());
      const proxActual = require('../utils/fechas').aISO(prospActual?.prosp_prox_gestion_fecha);
      if (proxActual && proxActual > fechaFirma) {
        prospUpdate.prosp_prox_gestion_fecha = fechaFirma;
        prospUpdate.prosp_prox_gestion_hora  = null;
      }
    }

    // PAP: la visita cumple la cita pendiente. Gana sobre el estado final.
    if (payload.quitar_prox && !payload.gest_prox_fecha) {
      prospUpdate.prosp_prox_gestion_fecha = null;
      prospUpdate.prosp_prox_gestion_hora  = null;
    }

    if (Object.keys(prospUpdate).length) {
      await SvProspecto.update(prospUpdate, { where: { prosp_id: payload.gest_prosp_id }, transaction: t });
    }

    // Venta: obligatoria al cerrar el contrato en las áreas que venden por producto.
    if (payload.venta || estadoNuevoAdvance?.estado_es_ganado) {
      await ventas.registrarAlCerrar({
        prospecto: await SvProspecto.findByPk(payload.gest_prosp_id, { transaction: t }),
        gestId: gest.gest_id,
        estadoNuevo: estadoNuevoAdvance,
        venta: payload.venta || null,
        usuarioId: asesorId,
        transaction: t
      });
    }

    // Hook cross-área: si pasó a estado final NO ganado en Previsión, disparar recuperación SVC
    if (payload.gest_estado_nuevo_id) {
      const [prospecto, estadoNuevo] = await Promise.all([
        SvProspecto.findByPk(payload.gest_prosp_id, { transaction: t }),
        Promise.resolve(estadoNuevoAdvance) // reusar el ya cargado
      ]);
      try {
        recuperacionGenerada = await recuperacionAuto.intentarRecuperacion({
          prospectoOrigen: prospecto,
          estadoNuevo,
          transaction: t
        });
      } catch (e) {
        // No bloquear el flujo principal si la recuperación auto falla
        logger.error(`[Gestiones] Falló recuperación auto: ${e.message}`);
      }
    }

    await t.commit();
  } catch (e) {
    try { await t.rollback(); } catch { /* el error que importa es el original */ }
    throw e;
  }

  // Devolver con relaciones cargadas + info de recuperación generada (si aplica).
  // Ya quedó guardada: si la lectura falla se devuelve sin relaciones. Un error haría que la
  // persona la registre otra vez.
  let result = gest;
  try {
    result = await SvGestion.findByPk(gest.gest_id, {
      include: [
        { model: SvResultado, as: 'resultado' },
        { model: SvEstado,    as: 'estadoNuevo' },
        { model: SvUsuario,   as: 'asesor', attributes: ['usr_id', 'usr_nombre', 'usr_apellido'] }
      ]
    });
  } catch (e) {
    logger.error(`[Gestiones] Quedó guardada, pero falló su lectura: gest_id=${gest.gest_id} ${e.message}`);
  }
  if (recuperacionGenerada) {
    (result.dataValues || result).recuperacion_svc = {
      prosp_id: recuperacionGenerada.prosp_id,
      mensaje: 'Se generó un prospecto SVC para recuperación de este cliente.'
    };
  }
  return result;
}

async function historial(prospId, { page = 1, limit = 20 } = {}) {
  const offset = (parseInt(page) - 1) * parseInt(limit);
  const { rows, count } = await SvGestion.findAndCountAll({
    where: { gest_prosp_id: prospId },
    include: [
      { model: SvResultado, as: 'resultado' },
      { model: SvEstado,    as: 'estadoNuevo' },
      { model: SvUsuario,   as: 'asesor', attributes: ['usr_id', 'usr_nombre', 'usr_apellido'] },
      // Solo quién firmó y cuándo: la imagen se pide aparte (firmaDe).
      { model: SvGestionFirma, as: 'firma', attributes: ['gf_nombre', 'gf_created_at'] }
    ],
    order: [['gest_fecha_hora', 'DESC']],
    limit: parseInt(limit),
    offset
  });
  return { items: rows, total: count, page: parseInt(page), limit: parseInt(limit), hasMore: offset + rows.length < count };
}

async function resumenDia(asesorId, fecha) {
  const { start, end } = rangoDia(fecha);
  const rows = await SvGestion.findAll({
    where: {
      gest_asesor_id: asesorId,
      gest_fecha_hora: { [Op.gte]: start, [Op.lte]: end }
    },
    attributes: [
      [fn('COUNT', col('gest_id')), 'total'],
      [fn('SUM', literal('CASE WHEN resultado.resultado_es_positivo = 1 THEN 1 ELSE 0 END')), 'positivas'],
      [fn('SUM', literal('CASE WHEN gest_canal = \'llamada\'    THEN 1 ELSE 0 END')), 'llamadas'],
      [fn('SUM', literal('CASE WHEN gest_canal = \'presencial\' THEN 1 ELSE 0 END')), 'presenciales']
    ],
    include: [{ model: SvResultado, as: 'resultado', attributes: [] }],
    raw: true
  });
  return rows[0] || { total: 0, positivas: 0, llamadas: 0, presenciales: 0 };
}

// Firma de una gestión, para mostrarla. null si la gestión no existe. La fecha sale como
// texto desde MySQL (hora de Bogotá de la sesión): un Date se correría al serializarse.
async function firmaDe(gestId) {
  const gest = await SvGestion.findByPk(gestId, { attributes: ['gest_id', 'gest_prosp_id'] });
  if (!gest) return null;
  const f = await SvGestionFirma.findByPk(gestId, {
    attributes: ['gf_nombre', 'gf_imagen', [fn('DATE_FORMAT', col('gf_created_at'), '%Y-%m-%d %H:%i'), 'fecha']],
    raw: true
  });
  return {
    gest_prosp_id: gest.gest_prosp_id,
    firma: f ? { nombre: f.gf_nombre, fecha: f.fecha, imagen: f.gf_imagen } : null
  };
}

const CANAL_PRESENCIAL = 'presencial';

// Reglas por canal en el área del prospecto (specs 2026-11-30 y 2026-12-01):
// todos los canales valen en todas las áreas, y solo Presencial en Prenecesidad
// exige la firma del cliente como constancia de la visita. Los demás canales no consultan nada.
async function reglasCanal(canal, areaId) {
  if (canal !== CANAL_PRESENCIAL) return { exigeFirma: false };
  const area = await SvArea.findByPk(areaId, { attributes: ['area_codigo'] });
  return { exigeFirma: area?.area_codigo === AREAS.PRENEC };
}

module.exports = { crear, historial, resumenDia, reglasCanal, firmaDe };
