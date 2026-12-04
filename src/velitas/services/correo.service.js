// Correo de recordatorio con la foto en el marco. Sale cuando el personal APRUEBA la foto en el panel, así
// lleva el encuadre ya revisado. Una sola vez por registro: si se desaprueba y se vuelve a aprobar no se
// repite, salvo que el envío anterior haya fallado. Nunca lanza: el resultado queda en el registro.
const fs = require('fs');
const loggerMantix = require('../../utils/logger');
const EVENTO = require('../dominio/evento');
const { componerRecuerdo } = require('./recuerdo.service');

function crearServicioCorreo({
  repo, fotos, obtenerConfig, notificar, componer = componerRecuerdo, logger = loggerMantix,
}) {
  async function enviarRecordatorio(id) {
    const config = obtenerConfig();
    if (!config.correo || config.correo.canal !== 'n8n') return { enviado: false, error: null };
    // Reserva atómica: dos aprobaciones seguidas (doble clic, dos pestañas) no envían dos correos.
    if (!(await repo.reservarCorreo(id))) return { enviado: false, error: null };

    let resultado;
    try {
      const r = await repo.paraCorreo(id);
      const ruta = r && fotos.ruta(r.foto_ruta);
      if (!ruta) throw new Error('registro o foto no encontrados');
      const jpg = await fs.promises.readFile(ruta);
      const imagen = await componer({ jpg, ancho: r.ancho, alto: r.alto, nombre: r.serQuerido, encuadre: r.encuadre });
      resultado = await notificar(config.correo, {
        nombre: r.nombre,
        correo: r.correo,
        serQuerido: r.serQuerido,
        imagenUrl: `${config.urlApi}/recuerdos/${r.token}.jpg`,
        imagen: imagen.toString('base64'),
        evento: EVENTO,
      });
    } catch (err) {
      resultado = { enviado: false, error: String((err && err.message) || 'error').slice(0, 255) };
    }
    if (!resultado.enviado) logger.error('velitas: no se envió el correo de recordatorio', { id, error: resultado.error });
    await repo.marcarCorreo(id, resultado).catch(() => {});
    return resultado;
  }

  return { enviarRecordatorio };
}

module.exports = { crearServicioCorreo };
