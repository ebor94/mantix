// Público y de solo lectura: lo que proyecta la pantalla del evento. Únicamente fotos APROBADAS y el
// nombre del ser querido; ningún dato de quien hizo el registro.
const express = require('express');
const VelitasError = require('../utils/VelitasError');

const envolver = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const noEncontrada = () => new VelitasError(404, 'NO_ENCONTRADO', 'No encontramos esa foto');

function crearRouterPantalla({ repo, fotos, limites }) {
  const router = express.Router();
  router.use(limites.pantalla);

  router.get('/fotos', envolver(async (req, res) => {
    // Sin caché: una foto aprobada (o retirada) debe reflejarse en la siguiente consulta de la pantalla.
    res.set('Cache-Control', 'no-store');
    res.json({ success: true, data: await repo.aprobadasParaPantalla() });
  }));

  router.get('/fotos/:id', envolver(async (req, res) => {
    if (!/^\d+$/.test(req.params.id)) throw noEncontrada();
    const registro = await repo.fotoPorId(Number(req.params.id), { soloAprobada: true });
    const ruta = registro && fotos.ruta(registro.foto_ruta);
    if (!ruta) throw noEncontrada();
    // Caché corta: si la foto se retira en el panel, deja de servirse en pocos minutos.
    res.set('Cache-Control', 'public, max-age=300');
    res.type('image/jpeg');
    await new Promise((ok, mal) => res.sendFile(ruta, (err) => (err ? mal(noEncontrada()) : ok())));
  }));

  return router;
}

module.exports = { crearRouterPantalla };
