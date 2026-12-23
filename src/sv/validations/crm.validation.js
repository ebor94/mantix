/**
 * sv/validations/crm.validation.js
 * Joi schemas para personas, prospectos, gestiones y listas.
 */
const Joi = require('joi');
const { diaISO, diaDelMes, motivoNoCompra } = require('./comunes');
const { hoyBogotaISO } = require('../utils/fechas');
const { MOTIVOS_NO_COMPRA, SIN_MOTIVO } = require('../utils/motivosNoCompra');

// Fecha de nacimiento: día sin hora y no posterior a hoy en Colombia.
const diaNacimiento = diaISO.custom((dia, helpers) => (dia > hoyBogotaISO() ? helpers.error('any.invalid') : dia));
const ventas = require('./ventas.validation');
const { AGRUPACIONES, COLUMNAS_RESUMEN } = require('../services/reporteVentasResumen');
const { MAX_ORDEN_SERVICIO, SIN_ESPACIOS } = require('../utils/ordenServicio');

// Número de la orden de servicio del ERP (spec 2026-12-01): opcional, sin espacios por dentro.
const ordenServicio = Joi.string().trim().max(MAX_ORDEN_SERVICIO).pattern(SIN_ESPACIOS).allow('', null);

// Firma del cliente en la gestión presencial (bloque 4): PNG como data URL. Se
// revisa que de verdad sea un PNG por sus primeros ocho bytes, no solo por el prefijo.
const FIRMA_PNG = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/;
const BYTES_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
function esPng(valor, helpers) {
  const datos = Buffer.from(valor.slice(valor.indexOf(',') + 1), 'base64');
  return datos.subarray(0, 8).equals(BYTES_PNG) ? valor : helpers.error('any.invalid');
}
const firma = Joi.object({
  imagen: Joi.string().max(300000).pattern(FIRMA_PNG).custom(esPng).required(),
  nombre: Joi.string().trim().min(2).max(150).required()
});

const personas = {
  buscar: Joi.object({
    telefono: Joi.string().min(7).required()
  }),
  create: Joi.object({
    persona_nombre:             Joi.string().min(2).max(100).required(),
    persona_apellido:           Joi.string().max(100).allow('', null),
    persona_telefono_principal: Joi.string().min(7).max(20).required(),
    persona_telefono_alterno:   Joi.string().max(20).allow('', null),
    persona_email:              Joi.string().email().allow('', null),
    persona_documento_tipo:     Joi.string().valid('CC', 'CE', 'PAS', 'TI', 'NIT').allow('', null),
    persona_documento_num:      Joi.string().max(20).allow('', null),
    persona_direccion:          Joi.string().max(250).allow('', null),
    persona_barrio:             Joi.string().max(100).allow('', null),
    persona_ciudad:             Joi.string().max(80).default('Cucuta')
  }),
  update: Joi.object({
    persona_nombre:             Joi.string().min(2).max(100),
    persona_apellido:           Joi.string().max(100).allow('', null),
    persona_telefono_principal: Joi.string().min(7).max(20),
    persona_telefono_alterno:   Joi.string().max(20).allow('', null),
    persona_email:              Joi.string().email().allow('', null),
    persona_documento_tipo:     Joi.string().valid('CC', 'CE', 'PAS', 'TI', 'NIT').allow('', null),
    persona_documento_num:      Joi.string().max(20).allow('', null),
    persona_direccion:          Joi.string().max(250).allow('', null),
    persona_barrio:             Joi.string().max(100).allow('', null),
    persona_ciudad:             Joi.string().max(80).allow('', null),
    persona_fecha_nacimiento:   diaNacimiento.allow('', null),
    persona_genero:             Joi.string().valid('M', 'F', 'N').allow('', null)
  }).min(1)
};

const prospectos = {
  list: Joi.object({
    page:  Joi.number().integer().min(1).default(1),
    // Hasta 500: el Kanban necesita ver todos los activos del grupo de una vez.
    limit: Joi.number().integer().min(1).max(500).default(20),
    // Filtros de área/grupo: el frontend los pasa según el contexto de la vista
    // para que un supervisor multi-área no mezcle áreas distintas.
    area_id:    Joi.number().integer(),
    grupo_id:   Joi.number().integer(),
    estado_id:  Joi.number().integer(),
    estado_codigo: Joi.string().max(40),
    fuente_id:  Joi.number().integer(),
    punto_id:   Joi.number().integer(),
    lista_id:   Joi.number().integer(),
    zona_pap:   Joi.string().max(100),
    subproceso: Joi.string().valid('nuevo', 'recuperacion'),  // SVC comercial
    q:          Joi.string().min(2),
    filtro_rapido: Joi.string().valid('urgentes', 'hoy', 'proximas', 'sin_gestion', 'cerrados'),
    prox_gestion_fecha: diaISO,
    prox_gestion_mes:   Joi.string().pattern(/^\d{4}-\d{2}$/),
    // Solo clientes que aún requieren gestión: la agenda de Prenecesidad (spec 2026-12-22)
    solo_pendientes:    Joi.boolean()
  }),
  panelDia: Joi.object({
    asesor_id:  Joi.number().integer(),
    area_id:    Joi.number().integer(),
    grupo_id:   Joi.number().integer(),
    subproceso: Joi.string().valid('nuevo', 'recuperacion'),
    fecha: Joi.date().iso()
  }),
  agendaMes: Joi.object({
    anio: Joi.number().integer().min(2025).max(2099).required(),
    mes:  Joi.number().integer().min(1).max(12).required(),
    area_id:  Joi.number().integer(),
    grupo_id: Joi.number().integer()
  }),
  create: Joi.object({
    prosp_area_id:    Joi.number().integer().required(),
    prosp_grupo_id:   Joi.number().integer().required(),
    prosp_persona_id: Joi.number().integer(),
    prosp_empresa_id: Joi.number().integer(),
    prosp_contacto_empresa_id: Joi.number().integer(),
    prosp_asesor_id:  Joi.number().integer(),
    prosp_estado_id:  Joi.number().integer().required(),
    prosp_fuente_id:  Joi.number().integer(),
    prosp_punto_id:   Joi.number().integer(),
    prosp_lista_id:   Joi.number().integer(),
    prosp_prox_gestion_fecha: diaISO.allow(null),
    prosp_prox_gestion_hora:  Joi.string().pattern(/^\d{2}:\d{2}(:\d{2})?$/).allow(null, ''),
    prosp_prioridad:  Joi.number().integer().min(1).max(5).default(3),
    prosp_zona_pap:   Joi.string().max(100).allow('', null),
    prosp_subproceso: Joi.string().valid('nuevo', 'recuperacion').allow(null),
    prosp_nota_inicial: Joi.string().allow('', null),
    prosp_orden_servicio: ordenServicio,
    productos: Joi.array().items(Joi.object({
      prod_id: Joi.number().integer().required(),
      es_principal: Joi.boolean().default(false),
      nota: Joi.string().max(200).allow('', null)
    })).default([])
  }).or('prosp_persona_id', 'prosp_empresa_id'),
  update: Joi.object({
    prosp_prox_gestion_fecha: diaISO.allow(null),
    prosp_prox_gestion_hora:  Joi.string().pattern(/^\d{2}:\d{2}(:\d{2})?$/).allow(null, ''),
    prosp_prioridad:          Joi.number().integer().min(1).max(5),
    prosp_zona_pap:           Joi.string().max(100).allow('', null),
    prosp_nota_inicial:       Joi.string().allow('', null),
    prosp_punto_id:           Joi.number().integer().allow(null),
    prosp_fuente_id:          Joi.number().integer().allow(null),
    prosp_orden_servicio:     ordenServicio,
    prosp_dia_pago:           diaDelMes.allow(null),  // día de pago de cada mes (spec 2026-12-03)
    // Orden de parque del ERP: el mismo validador que la de salas; el cero de adelante no se toca (spec 2026-12-16)
    prosp_orden_parque:       ordenServicio
  }).min(1),
  // prod_id es opcional: los que llegan sin él se ignoran, no se rechazan.
  productos: Joi.object({
    productos: Joi.array().items(Joi.object({
      prod_id: Joi.number().integer().allow(null),
      es_principal: Joi.boolean().default(false),
      nota: Joi.string().max(200).allow('', null)
    })).required()
  }),
  reasignar: Joi.object({
    nuevo_asesor_id: Joi.number().integer().required(),
    motivo:          Joi.string().max(250).allow('').optional()
  })
};

const gestiones = {
  create: Joi.object({
    gest_prosp_id:        Joi.number().integer().required(),
    // gest_asesor_id no se acepta: la gestión queda a nombre de quien la
    // registra (validate usa stripUnknown, así que si llega se descarta).
    gest_resultado_id:    Joi.number().integer().allow(null),
    gest_estado_nuevo_id: Joi.number().integer().allow(null),
    gest_canal:           Joi.string().valid('llamada', 'whatsapp', 'presencial', 'correo').default('llamada'),
    gest_comentario:      Joi.string().allow('', null),
    gest_motivo_no_compra: motivoNoCompra,   // al descartar en Prenecesidad; ver motivoNoCompra.service
    gest_duracion_seg:    Joi.number().integer().min(0).allow(null),
    gest_prox_fecha:      diaISO.allow(null),
    gest_prox_hora:       Joi.string().pattern(/^\d{2}:\d{2}(:\d{2})?$/).allow(null, ''),
    quitar_prox:          Joi.boolean(),   // PAP: la visita cumple la cita pendiente
    gest_ubicacion_lat:   Joi.number().min(-90).max(90).allow(null),
    gest_ubicacion_lng:   Joi.number().min(-180).max(180).allow(null),
    gest_fecha_hora:      Joi.date().iso(),
    venta:                ventas.venta,  // solo al cerrar el contrato; ver ventas.service
    firma:                firma    // presencial en Prenecesidad: la exige el controlador (reglasCanal)
  }),
  list: Joi.object({
    page:  Joi.number().integer().min(1).default(1),
    limit: Joi.number().integer().min(1).max(100).default(20),
    prosp_id: Joi.number().integer().required()
  }),
  resumenDia: Joi.object({
    asesor_id: Joi.number().integer(),
    fecha: Joi.date().iso()
  })
};

const listas = {
  cargar: Joi.object({
    area_id:  Joi.number().integer().required(),
    grupo_id: Joi.number().integer().required(),
    fuente_id: Joi.number().integer().required(),
    asesor_id: Joi.number().integer().required(),
    nombre:   Joi.string().max(150).allow('', null)
  })
};

const reportes = {
  dashboard: Joi.object({
    area_id:  Joi.number().integer(),
    grupo_id: Joi.number().integer(),
    asesor_id: Joi.number().integer(),
    fecha:    Joi.date().iso()
  }),
  asesor: Joi.object({
    mes:   Joi.number().integer().min(1).max(12),
    anio:  Joi.number().integer().min(2025).max(2099),
    desde: Joi.date().iso(),
    hasta: Joi.date().iso()
  }),
  equipo: Joi.object({
    grupo_id: Joi.number().integer().required(),
    fecha:    Joi.date().iso(),  // legacy: día único
    desde:    Joi.date().iso(),  // nuevo: rango
    hasta:    Joi.date().iso()
  }),
  // Gestiones de un asesor en el rango del panel (spec 2026-12-10). El panel manda las dos fechas.
  equipoGestiones: Joi.object({
    asesor_id: Joi.number().integer().min(1).required(),
    desde:     diaISO.required(),
    hasta:     diaISO.required(),
    page:      Joi.number().integer().min(1).default(1),
    limit:     Joi.number().integer().min(1).max(100).default(20)
  }),
  // Clientes vencidos de un asesor en un grupo del panel (spec 2026-12-23).
  equipoVencidas: Joi.object({
    asesor_id: Joi.number().integer().min(1).required(),
    grupo_id:  Joi.number().integer().min(1).required(),
    page:      Joi.number().integer().min(1).default(1),
    limit:     Joi.number().integer().min(1).max(50).default(20)
  }),
  // Reportes de Prenecesidad (spec 2026-12-09). El rango se completa y se revisa en el controlador.
  prenecNuevos: Joi.object({
    desde:     diaISO,
    hasta:     diaISO,
    origen:    Joi.string().valid('todos', 'asesor', 'lista').default('todos'),
    asesor_id: Joi.number().integer().min(1),
    page:      Joi.number().integer().min(1).default(1),
    limit:     Joi.number().integer().min(1).max(100).default(50)
  }),
  prenecDescartados: Joi.object({
    desde:     diaISO,
    hasta:     diaISO,
    motivo:    Joi.any().valid(...MOTIVOS_NO_COMPRA, SIN_MOTIVO),
    asesor_id: Joi.number().integer().min(1),
    page:      Joi.number().integer().min(1).default(1),
    limit:     Joi.number().integer().min(1).max(100).default(50)
  }),
  // Salas de velación (spec 2026-12-10). El rango se completa y se revisa en el controlador.
  prenecSalas: Joi.object({
    desde: diaISO,
    hasta: diaISO
  }),
  // Excel de lo que se ve en pantalla: los ids de las filas en el orden de la pantalla.
  prenecSalasExcel: Joi.object({
    desde: diaISO.required(),
    hasta: diaISO.required(),
    ids:   Joi.array().items(Joi.number().integer().min(1)).min(1).max(2000).unique().required()
  }),
  // Ventas (spec 2026-12-11). El rango se completa y se revisa en el controlador.
  prenecVentas: Joi.object({
    desde: diaISO,
    hasta: diaISO
  }),
  // Excel de lo que se ve: ids en el orden del detalle (hasta TOPE_VENTAS = 3000 de
  // reporteVentas.service), agrupación y orden del resumen, filtro de productos y textos.
  prenecVentasExcel: Joi.object({
    desde: diaISO.required(),
    hasta: diaISO.required(),
    ids: Joi.array().items(Joi.number().integer().min(1)).min(1).max(3000).unique().required(),
    agrupar_por: Joi.string().valid(...AGRUPACIONES).default('fuente'),
    orden_resumen: Joi.object({
      columna: Joi.string().valid(...COLUMNAS_RESUMEN).required(),
      sentido: Joi.string().valid('asc', 'desc').required()
    }).default({ columna: 'total', sentido: 'desc' }),
    productos: Joi.object({
      categoria: Joi.string().max(50).allow(null).default(null),
      prod_id: Joi.number().integer().min(1).allow(null).default(null)
    }).default({ categoria: null, prod_id: null }),
    filtros_texto: Joi.array().items(Joi.string().max(120)).max(10).default([])
  })
};

const buscador = {
  buscar: Joi.object({
    q: Joi.string().min(2).required(),
    limit: Joi.number().integer().min(1).max(20).default(5)
  })
};

module.exports = { personas, prospectos, gestiones, listas, reportes, buscador };
