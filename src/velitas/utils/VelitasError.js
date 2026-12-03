// Error controlado del módulo: el manejador lo convierte en { success:false, motivo, message, errores }.
class VelitasError extends Error {
  constructor(statusCode, motivo, message, errores) {
    super(message);
    this.name = 'VelitasError';
    this.statusCode = statusCode;
    this.motivo = motivo;
    this.errores = errores;
  }
}

module.exports = VelitasError;
