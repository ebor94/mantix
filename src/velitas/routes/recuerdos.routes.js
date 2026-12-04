// Público por enlace privado: la imagen del correo de recordatorio (la foto en el marco con el nombre).
// Solo la conoce quien recibió el correo (token aleatorio de 128 bits). Se dibuja al pedirla, con el
// encuadre vigente: si el personal lo ajusta en el panel, el correo ya enviado muestra el ajuste.
const fs = require('fs');
const express = require('express');
const VelitasError = require('../utils/VelitasError');

const envolver = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const noEncontrada = () => new VelitasError(404, 'NO_ENCONTRADO', 'No encontramos esa imagen');

function crearRouterRecuerdos({ repo, fotos, limites, componer }) {
  const router = express.Router();
  router.use(limites.pantalla);

  router.get('/:archivo', envolver(async (req, res) => {
    const coincide = /^([0-9a-f]{32})\.jpg$/.exec(req.params.archivo);
    if (!coincide) throw noEncontrada();
    const registro = await repo.recuerdoPorToken(coincide[1]);
    const ruta = registro && fotos.ruta(registro.foto_ruta);
    if (!ruta) throw noEncontrada();
    const jpg = await fs.promises.readFile(ruta).catch(() => { throw noEncontrada(); });
    const imagen = await componer({
      jpg, ancho: registro.ancho, alto: registro.alto, nombre: registro.nombre, encuadre: registro.encuadre,
    });
    // Los clientes de correo (y el proxy de imágenes de Gmail) la guardan; una hora basta para ver ajustes.
    res.set('Cache-Control', 'private, max-age=3600');
    res.type('image/jpeg').send(imagen);
  }));

  return router;
}

module.exports = { crearRouterRecuerdos };
