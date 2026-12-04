// Orquesta un registro: validar → procesar y guardar la foto → insertar (queda pendiente de aprobación).
// Si la inserción falla después de escribir el archivo, lo borra.
const crypto = require('crypto');
const loggerMantix = require('../../utils/logger');
const VelitasError = require('../utils/VelitasError');
const EVENTO = require('../dominio/evento');
const { componerRecuerdo } = require('./recuerdo.service');
const { validarRegistro } = require('../dominio/validaciones');
const { crearLimitador } = require('./limitadorConcurrencia');

const MENSAJE_VALIDACION = 'Revisa los datos marcados e inténtalo de nuevo.';
const MENSAJE_CERRADAS = 'El registro para la Noche de Velitas ya cerró. Gracias por tu interés.';

// Procesar fotos es lo caro (CPU y memoria, sobre todo HEIC) y corre dentro del proceso de Mantix.
const limitadorFotos = crearLimitador({
  maximo: 2,
  maxEnEspera: 20,
  errorLleno: () => new VelitasError(503, 'OCUPADO',
    'Estamos recibiendo muchos registros en este momento. Inténtalo de nuevo en un minuto.'),
});

const limiteDocumento = (max) => {
  const mensaje = `Con este documento ya registraste ${max} ${max === 1 ? 'ser querido' : 'seres queridos'}, el máximo permitido.`;
  return new VelitasError(409, 'LIMITE_DOCUMENTO', mensaje, { documento: mensaje });
};

function crearServicioRegistro({
  repo, fotos, obtenerConfig, limitador = limitadorFotos, notificar = async () => ({ enviado: false, error: null }),
  componer = componerRecuerdo, logger = loggerMantix,
}) {
  async function registrar({ cuerpo, archivo = null, ip = null, userAgent = null }) {
    const config = obtenerConfig();
    if (!config.abiertas) throw new VelitasError(403, 'CERRADAS', MENSAJE_CERRADAS);

    const v = validarRegistro(cuerpo, { versionPolitica: config.versionPolitica, hayFoto: Boolean(archivo) });
    if (!v.ok) throw new VelitasError(422, 'VALIDACION', MENSAJE_VALIDACION, v.errores);

    // Una misma persona puede registrar a varios seres queridos, con un tope para frenar abusos.
    if ((await repo.contarPorDocumento(v.datos.documento)) >= config.maxPorDocumento) {
      throw limiteDocumento(config.maxPorDocumento);
    }

    const procesada = await limitador.ejecutar(async () => {
      try {
        return await fotos.procesar(archivo);
      } catch (err) {
        // Solo un error controlado de la foto es culpa del usuario; cualquier otro se propaga (500 genérico).
        if (!(err instanceof VelitasError)) throw err;
        throw new VelitasError(422, 'VALIDACION', MENSAJE_VALIDACION, { foto: err.message });
      }
    });
    const { nombre, bytes } = await fotos.guardar(procesada);
    // Enlace privado a la imagen del correo: imposible de adivinar, distinto del id.
    const token = crypto.randomBytes(16).toString('hex');
    try {
      const id = await repo.crear({
        ...v.datos, foto_ruta: nombre, foto_bytes: bytes, foto_ancho: procesada.ancho, foto_alto: procesada.alto,
        recuerdo_token: token, ip, user_agent: userAgent,
      });
      const aviso = {
        id, token, correo: v.datos.correo, nombre: v.datos.nombre_completo, serQuerido: v.datos.nombre_ser_querido,
        jpg: procesada.jpg, ancho: procesada.ancho, alto: procesada.alto,
      };
      return { id, aviso };
    } catch (err) {
      await fotos.borrar([nombre]).catch(() => {});
      throw err;
    }
  }

  /**
   * Correo de recordatorio con la foto tal como se verá en la pantalla (encuadre automático: aún no se ha
   * revisado). Se llama después de responder al usuario y nunca lanza; el resultado queda en el registro.
   */
  async function notificarRegistro(aviso) {
    const config = obtenerConfig();
    if (!config.correo || config.correo.canal !== 'n8n') return { enviado: false, error: null };
    let resultado;
    try {
      const imagen = await componer({ jpg: aviso.jpg, ancho: aviso.ancho, alto: aviso.alto, nombre: aviso.serQuerido });
      resultado = await notificar(config.correo, {
        nombre: aviso.nombre,
        correo: aviso.correo,
        serQuerido: aviso.serQuerido,
        imagenUrl: `${config.urlApi}/recuerdos/${aviso.token}.jpg`,
        imagen: imagen.toString('base64'),
        evento: EVENTO,
      });
    } catch (err) {
      resultado = { enviado: false, error: String((err && err.message) || 'error').slice(0, 255) };
    }
    if (!resultado.enviado) logger.error('velitas: no se envió el correo de recordatorio', { id: aviso.id, error: resultado.error });
    await repo.marcarCorreo(aviso.id, resultado).catch(() => {});
    return resultado;
  }

  return { registrar, notificarRegistro };
}

module.exports = { crearServicioRegistro, MENSAJE_CERRADAS };
