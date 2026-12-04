const express = require('express');
const VelitasError = require('../utils/VelitasError');
const { crearOrigen } = require('../middleware/origen');
const { subida } = require('../middleware/subida');
const { MENSAJE_CERRADAS } = require('../services/registrar.service');

function crearRouterPublico({ obtenerConfig, servicio, limites }) {
  const router = express.Router();
  const origen = crearOrigen(obtenerConfig);
  // Corta antes de que Multer reciba hasta 10 MB de foto.
  const abiertas = (req, res, next) => (obtenerConfig().abiertas ? next() : next(new VelitasError(403, 'CERRADAS', MENSAJE_CERRADAS)));

  router.get('/estado', (req, res) => {
    const config = obtenerConfig();
    res.json({ success: true, data: { abiertas: config.abiertas, versionPolitica: config.versionPolitica } });
  });

  router.post('/registros', origen, limites.registros, abiertas, subida, async (req, res, next) => {
    try {
      // Sin multipart ni parser de cuerpo, Express deja req.body sin definir.
      if (!req.body) req.body = {};
      // Honeypot: los bots llenan el campo oculto; se les responde éxito sin guardar nada.
      if (String(req.body.sitio_web || '').trim()) return res.status(201).json({ success: true });
      const { aviso } = await servicio.registrar({
        cuerpo: req.body, archivo: req.file ? req.file.buffer : null, ip: req.ip, userAgent: req.get('User-Agent'),
      });
      res.status(201).json({ success: true });
      // El correo sale después de responder: dibujar la imagen y enviarla no hace esperar a quien se registra.
      if (aviso) Promise.resolve(servicio.notificarRegistro(aviso)).catch(() => {});
      return undefined;
    } catch (err) {
      return next(err);
    }
  });

  return router;
}

module.exports = { crearRouterPublico };
