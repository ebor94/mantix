/**
 * sv/utils/ordenServicio.js
 * Número de la orden de servicio del ERP Karingsoft que se guarda en el
 * prospecto (prosp_orden_servicio, spec 2026-12-01). Tiene el mismo largo que
 * orden_servicio en el ERP (MAX_CONTRATO en karingsoft.service) y no lleva espacios.
 */
const MAX_ORDEN_SERVICIO = 20;
const SIN_ESPACIOS = /^\S+$/;

// El número sin espacios alrededor, o null si no sirve: vacío, con espacios por
// dentro o más largo que la columna.
function ordenServicioValida(valor) {
  const texto = String(valor ?? '').trim();
  return texto && texto.length <= MAX_ORDEN_SERVICIO && SIN_ESPACIOS.test(texto) ? texto : null;
}

module.exports = { MAX_ORDEN_SERVICIO, SIN_ESPACIOS, ordenServicioValida };
