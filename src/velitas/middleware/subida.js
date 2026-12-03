const multer = require('multer');
const VelitasError = require('../utils/VelitasError');

const MAX_BYTES = 10 * 1024 * 1024;
const MENSAJE_GRANDE = 'La foto supera los 10 MB. Elige una más liviana.';

const subir = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_BYTES, files: 1, fields: 20, fieldSize: 4 * 1024 },
}).single('foto');

/** multipart/form-data con una foto en memoria; traduce los errores de Multer al contrato. */
function subida(req, res, next) {
  subir(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') return next(new VelitasError(413, 'FOTO_GRANDE', MENSAJE_GRANDE, { foto: MENSAJE_GRANDE }));
    return next(new VelitasError(400, 'FORMULARIO', 'No pudimos leer el formulario. Inténtalo de nuevo.'));
  });
}

module.exports = { subida, MAX_BYTES };
