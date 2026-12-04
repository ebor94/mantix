// Canal del correo de recordatorio. Nunca lanza: un fallo del correo no puede deshacer un registro.
const axios = require('axios');

function crearNotificador(correo, http = axios) {
  if (!correo || correo.canal !== 'n8n') return { activo: false, async notificar() { return { enviado: false, error: null }; } };
  return {
    activo: true,
    async notificar(datos) {
      try {
        await http.post(correo.url, datos, {
          headers: { 'X-Velitas-Secreto': correo.secreto }, timeout: 20000, maxBodyLength: 5 * 1024 * 1024,
        });
        return { enviado: true, error: null };
      } catch (err) {
        const detalle = err && err.response && err.response.data && err.response.data.mensaje;
        return { enviado: false, error: String(detalle || (err && err.message) || 'error').slice(0, 255) };
      }
    },
  };
}

module.exports = { crearNotificador };
