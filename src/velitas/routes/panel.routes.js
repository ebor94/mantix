const express = require('express');
const VelitasError = require('../utils/VelitasError');
const { crearOrigen } = require('../middleware/origen');
const { firmarToken, credencialesValidas, crearAutenticacion } = require('../middleware/autenticacion');
const { ESTADOS, validarEncuadre } = require('../dominio/validaciones');

const envolver = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const noEncontrado = (que) => new VelitasError(404, 'NO_ENCONTRADO', `No encontramos ese ${que}`);

function crearRouterPanel({
  obtenerConfig, repo, fotos, limites, correo,
}) {
  const router = express.Router();
  const autenticar = crearAutenticacion(obtenerConfig);

  router.post('/login', crearOrigen(obtenerConfig), limites.login, (req, res, next) => {
    const config = obtenerConfig();
    const { usuario, clave } = req.body || {};
    if (!credencialesValidas(config, usuario, clave)) {
      return next(new VelitasError(401, 'CREDENCIALES', 'Usuario o clave incorrectos'));
    }
    return res.json({ success: true, data: { token: firmarToken(config) } });
  });

  router.use(autenticar);

  router.get('/registros', envolver(async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    res.json({ success: true, data: await repo.listar() });
  }));

  router.patch('/registros/:id', envolver(async (req, res) => {
    if (!/^\d+$/.test(req.params.id)) throw noEncontrado('registro');
    const estado = req.body && req.body.estado;
    if (!ESTADOS.includes(estado)) {
      throw new VelitasError(422, 'VALIDACION', 'Estado inválido', { estado: `Usa uno de: ${ESTADOS.join(', ')}` });
    }
    const id = Number(req.params.id);
    if (!(await repo.cambiarEstado(id, estado))) throw noEncontrado('registro');
    res.json({ success: true, data: { id, estado } });
    // Aprobada: sale el correo con la foto ya encuadrada (después de responder; nunca bloquea el panel).
    if (estado === 'aprobada' && correo) Promise.resolve(correo.enviarRecordatorio(id)).catch(() => {});
  }));

  // Encuadre manual de la foto en el marco: { encuadre: { zoom, x, y } } o { encuadre: null } (automático).
  router.put('/registros/:id/encuadre', envolver(async (req, res) => {
    if (!/^\d+$/.test(req.params.id)) throw noEncontrado('registro');
    const { ok, encuadre } = validarEncuadre(req.body ? req.body.encuadre : undefined);
    if (!ok) {
      throw new VelitasError(422, 'VALIDACION', 'Encuadre inválido', {
        encuadre: 'Usa { zoom: 0.3–5, x: 0–100, y: 0–100 } o null',
      });
    }
    if (!(await repo.guardarEncuadre(Number(req.params.id), encuadre))) throw noEncontrado('registro');
    res.json({ success: true, data: { id: Number(req.params.id), encuadre } });
  }));

  // Girar la foto guardada: { grados: 90 | 180 | 270 } (a la derecha). Devuelve las nuevas medidas.
  router.put('/registros/:id/girar', envolver(async (req, res) => {
    if (!/^\d+$/.test(req.params.id)) throw noEncontrado('registro');
    const grados = req.body && req.body.grados;
    if (![90, 180, 270].includes(grados)) {
      throw new VelitasError(422, 'VALIDACION', 'Giro inválido', { grados: 'Usa 90, 180 o 270' });
    }
    const id = Number(req.params.id);
    const registro = await repo.fotoPorId(id);
    if (!registro || !fotos.ruta(registro.foto_ruta)) throw noEncontrado('registro');
    const nueva = await fotos.girar(registro.foto_ruta, grados);
    const datos = { foto_ruta: nueva.nombre, foto_bytes: nueva.bytes, foto_ancho: nueva.ancho, foto_alto: nueva.alto };
    if (!(await repo.reemplazarFoto(id, datos))) {
      await fotos.borrar([nueva.nombre]);
      throw noEncontrado('registro');
    }
    await fotos.borrar([registro.foto_ruta]);
    res.json({ success: true, data: { id, foto_ancho: nueva.ancho, foto_alto: nueva.alto, encuadre: null } });
  }));

  router.get('/fotos/:id', envolver(async (req, res) => {
    if (!/^\d+$/.test(req.params.id)) throw noEncontrado('registro');
    const registro = await repo.fotoPorId(Number(req.params.id));
    const ruta = registro && fotos.ruta(registro.foto_ruta);
    if (!ruta) throw noEncontrado('registro');
    res.set('Cache-Control', 'private, no-store');
    res.type('image/jpeg');
    await new Promise((ok, mal) => res.sendFile(ruta, (err) => (err ? mal(noEncontrado('registro')) : ok())));
  }));

  return router;
}

module.exports = { crearRouterPanel };
