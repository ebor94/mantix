/**
 * sv/utils/conTope.js
 * Tope de tiempo de las lecturas del ERP Karingsoft. Lo usan datosServicio
 * (salas y orden de servicio) y ordenParque (spec 2026-12-16), para que el tope
 * no quede escrito dos veces.
 */

// GenFlow corta la petición a los 15 s. Si el ERP tarda más (conexión caída:
// ~15 s; consulta lenta: hasta 20 s), el navegador se rendiría antes de recibir
// el aviso. Con este tope el backend siempre alcanza a contestar con erp_error.
const TIEMPO_ERP_MS = 10000;
const ERP_ERROR = 'No se pudieron leer los datos del ERP.';
const TOPE = Symbol('tope');

/**
 * Espera la promesa hasta «ms» milisegundos.
 * - Si llega a tiempo: { aTiempo: true, valor }.
 * - Si se pasa: { aTiempo: false }. La promesa sigue corriendo; si después
 *   falla, ese error queda atendido y no tumba el proceso.
 * - Si falla antes del tope: lanza ese error.
 * Siempre limpia el temporizador.
 */
async function conTope(promesa, ms) {
  let temporizador;
  promesa.catch(() => {}); // si pierde la carrera y luego falla, no queda sin atender
  const tope = new Promise((resolve) => {
    temporizador = setTimeout(() => resolve(TOPE), ms);
  });
  try {
    const valor = await Promise.race([promesa, tope]);
    return valor === TOPE ? { aTiempo: false } : { aTiempo: true, valor };
  } finally {
    clearTimeout(temporizador);
  }
}

module.exports = { conTope, TIEMPO_ERP_MS, ERP_ERROR };
