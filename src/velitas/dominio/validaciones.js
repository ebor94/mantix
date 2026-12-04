// Validación pura de un registro. El frontend tiene una copia equivalente; aquí se decide.
const MENSAJES = {
  nombre_completo: 'Escribe tus nombres y apellidos.',
  documento: 'Escribe tu número de documento: entre 5 y 15 caracteres, sin puntos ni espacios.',
  telefono: 'Escribe un número de 10 dígitos (celular que empiece por 3 o fijo que empiece por 60).',
  correo: 'Escribe un correo electrónico válido: allí te enviaremos el recordatorio con la foto.',
  nombre_ser_querido: 'Escribe el nombre de tu ser querido.',
  foto: 'Elige una fotografía de tu ser querido.',
  politica: 'Para registrarte necesitamos tu autorización de tratamiento de datos.',
  politicaVersion: 'La autorización de datos se actualizó. Recarga la página para leer la versión vigente.',
};

const UTM = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'fbclid'];
const ESTADOS = ['pendiente', 'aprobada', 'rechazada'];

// Sin espacios, una @, dominio con punto y terminación de al menos 2 letras.
const CORREO = /^[^\s@]+@[^\s@]+\.[^\s@.]{2,}$/;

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

  const correo = texto(c.correo).toLowerCase();
  if (correo.length > 150 || !CORREO.test(correo)) errores.correo = MENSAJES.correo;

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
      nombre_completo: nombre, documento, telefono, correo, nombre_ser_querido: serQuerido,
      version_politica: versionPolitica, utm,
    },
  };
}

// Encuadre manual que se ajusta en el panel: zoom sobre el recorte que llena el hueco (menos de 1 deja ver la
// foto completa sobre su difuminado) y el punto de la
// foto (en %) que queda en el centro. null vuelve al encuadre automático.
const LIMITES_ENCUADRE = { zoom: [0.3, 5], x: [0, 100], y: [0, 100] };

function validarEncuadre(valor) {
  if (valor === null) return { ok: true, encuadre: null };
  if (!valor || typeof valor !== 'object' || Array.isArray(valor)) return { ok: false };
  const encuadre = {};
  for (const [clave, [min, max]] of Object.entries(LIMITES_ENCUADRE)) {
    const n = valor[clave];
    if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max) return { ok: false };
    encuadre[clave] = Math.round(n * 100) / 100;
  }
  return { ok: true, encuadre };
}

module.exports = { validarRegistro, validarEncuadre, MENSAJES, ESTADOS };
