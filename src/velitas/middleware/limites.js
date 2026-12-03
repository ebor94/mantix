const rateLimit = require('express-rate-limit');
const VelitasError = require('../utils/VelitasError');

const VENTANA = 15 * 60 * 1000;
const excedido = (req, res, next) => next(new VelitasError(429, 'DEMASIADOS_INTENTOS',
  'Recibimos muchos intentos desde tu conexión. Espera unos minutos e inténtalo de nuevo.'));

/** Los limitadores se crean una vez, al construir el router (lo exige express-rate-limit). */
function crearLimites(obtenerConfig) {
  const comunes = { windowMs: VENTANA, standardHeaders: true, legacyHeaders: false, handler: excedido };
  return {
    registros: rateLimit({ ...comunes, limit: () => obtenerConfig().limiteRegistros }),
    // Solo cuentan los fallos: el token vive en memoria y el personal comparte la IP de la oficina.
    login: rateLimit({ ...comunes, limit: 5, skipSuccessfulRequests: true }),
    // La pantalla pide la lista cada 30 s y cada foto una vez; holgado para varias pantallas tras la misma IP.
    pantalla: rateLimit({ ...comunes, limit: 3000 }),
  };
}

module.exports = { crearLimites };
