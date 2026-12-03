const VelitasError = require('../utils/VelitasError');

/** Solo acepta peticiones de navegador desde los orígenes del formulario (VELITAS_ORIGENES). */
const crearOrigen = (obtenerConfig) => (req, res, next) => {
  const origen = req.get('Origin');
  if (!origen || !obtenerConfig().origenes.includes(origen)) {
    return next(new VelitasError(403, 'ORIGEN', 'Origen no permitido'));
  }
  return next();
};

module.exports = { crearOrigen };
