// Validación pura de un registro. El frontend tiene una copia equivalente; aquí se decide.
const MENSAJES = {
  nombre_completo: 'Escribe tus nombres y apellidos.',
  documento: 'Escribe tu número de documento: entre 5 y 15 caracteres, sin puntos ni espacios.',
  telefono: 'Escribe un número de 10 dígitos (celular que empiece por 3 o fijo que empiece por 60).',
  nombre_ser_querido: 'Escribe el nombre de tu ser querido.',
  foto: 'Elige una fotografía de tu ser querido.',
  politica: 'Para registrarte necesitamos tu autorización de tratamiento de datos.',
  politicaVersion: 'La autorización de datos se actualizó. Recarga la página para leer la versión vigente.',
};

const UTM = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'fbclid'];
const ESTADOS = ['pendiente', 'aprobada', 'rechazada'];

const texto = (v) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '');
const normalizarDocumento = (v) => (typeof v === 'string' ? v.replace(/[\s.-]/g, '').toUpperCase() : '');
function normalizarTelefono(v) {
  const digitos = typeof v === 'string' ? v.replace(/\D/g, '') : '';
  return digitos.length === 12 && digitos.startsWith('57') ? digitos.slice(2) : digitos;
}

function validarRegistro(cuerpo, { versionPolitica, hayFoto }) {
  const c = cuerpo || {};
  const errores = {};

  const nombre = texto(c.nombre_completo);
  if (nombre.split(' ').length < 2 || nombre.length > 120) errores.nombre_completo = MENSAJES.nombre_completo;

  const documento = normalizarDocumento(c.documento);
  if (!/^[A-Z0-9]{5,15}$/.test(documento)) errores.documento = MENSAJES.documento;

  const telefono = normalizarTelefono(c.telefono);
  if (!/^(3\d{9}|60\d{8})$/.test(telefono)) errores.telefono = MENSAJES.telefono;

  const serQuerido = texto(c.nombre_ser_querido);
  if (serQuerido.length < 2 || serQuerido.length > 80) errores.nombre_ser_querido = MENSAJES.nombre_ser_querido;

  if (!hayFoto) errores.foto = MENSAJES.foto;

  if (texto(c.acepta_politica) !== 'true') errores.acepta_politica = MENSAJES.politica;
  else if (texto(c.version_politica) !== versionPolitica) errores.acepta_politica = MENSAJES.politicaVersion;

  const utm = {};
  for (const clave of UTM) utm[clave] = texto(c[clave]).slice(0, 255) || null;

  return {
    ok: Object.keys(errores).length === 0,
    errores,
    datos: {
      nombre_completo: nombre, documento, telefono, nombre_ser_querido: serQuerido,
      version_politica: versionPolitica, utm,
    },
  };
}

module.exports = { validarRegistro, MENSAJES, ESTADOS };
