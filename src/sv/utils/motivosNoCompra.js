/**
 * sv/utils/motivosNoCompra.js — motivos de no compra al descartar un cliente de
 * Prenecesidad (spec 2026-12-03). Se guarda el código; los nombres que ve el asesor
 * están en GenFlow (src/utils/motivosNoCompra.js), en el mismo orden.
 */
const MOTIVO_OTRO = 'OTRO';

const MOTIVOS_NO_COMPRA = [
  'SITUACION_ECONOMICA',
  'TRASLADO_RESTOS',
  'COMPRA_EN_EL_MOMENTO',
  'PROBLEMAS_FAMILIARES',
  MOTIVO_OTRO
];

// Código del estado que pide el motivo (en producción, el 6 del grupo Telemercadeo).
const ESTADO_DESCARTADO = 'DESCARTADO';

// Filtro del reporte de descartados (spec 2026-12-09): los que no tienen motivo, como los
// descartados antes de la migración 033 o los cargados desde el Excel de telemercadeo.
const SIN_MOTIVO = 'SIN_MOTIVO';

module.exports = { MOTIVOS_NO_COMPRA, MOTIVO_OTRO, ESTADO_DESCARTADO, SIN_MOTIVO };
