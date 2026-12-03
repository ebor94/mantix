// Lectura y validación de las variables del módulo Velitas. Nunca lanza: si algo falta, el router
// responde 503 y Mantix sigue arrancando. La conexión reutiliza las DB_* de Mantix (misma base).
const path = require('path');

const vacia = (v) => v === undefined || v === null || String(v).trim() === '';
const recortada = (v) => (vacia(v) ? undefined : String(v).trim());

const CONEXION = ['DB_HOST', 'DB_USER', 'DB_PASSWORD'];
const PROPIAS = ['VELITAS_PANEL_USUARIO', 'VELITAS_PANEL_CLAVE', 'VELITAS_JWT_SECRET', 'VELITAS_VERSION_POLITICA'];
const OTROS_SECRETOS = ['JWT_SECRET', 'IDENTIDAD_JWT_SECRET', 'TRK_JWT_SECRET', 'PORTERIA_JWT_SECRET', 'DUELO_JWT_SECRET'];

const faltantesDe = (env, nombres) => nombres.filter((n) => vacia(env[n]));

// Raíz del backend calculada desde este archivo (no desde process.cwd(), que depende de cómo arranque PM2).
const RAIZ_BACKEND = path.resolve(__dirname, '../../..');
// Mantix sirve <raíz>/uploads como estático público (app.js): las fotos nunca pueden quedar ahí, porque las
// pendientes y rechazadas no deben verse; la pantalla solo sirve las aprobadas por su propio endpoint.
const UPLOADS = path.join(RAIZ_BACKEND, 'uploads');

/** Carpeta absoluta de fotos (res.sendFile exige ruta absoluta), o null si cae dentro de uploads/. */
function resolverFotosPath(valor) {
  const ruta = path.resolve(RAIZ_BACKEND, valor ?? path.join('datos', 'velitas', 'fotos'));
  const relativa = path.relative(UPLOADS, ruta);
  const dentroDeUploads = relativa === '' || (relativa !== '..' && !relativa.startsWith(`..${path.sep}`) && !path.isAbsolute(relativa));
  return dentroDeUploads ? null : ruta;
}

/** Solo la conexión (la usa también `npm run velitas:migrate`). */
function leerConexion(env = process.env) {
  const faltantes = faltantesDe(env, CONEXION);
  if (faltantes.length > 0) return { ok: false, motivo: `Faltan variables: ${faltantes.join(', ')}` };
  return {
    ok: true,
    db: {
      host: env.DB_HOST,
      port: parseInt(env.DB_PORT, 10) || 3306,
      user: env.DB_USER,
      password: env.DB_PASSWORD,
      database: vacia(env.DB_NAME) ? 'serfuweb' : env.DB_NAME,
    },
  };
}

// Entero positivo o el valor por defecto si la variable está vacía; cualquier otra cosa invalida la configuración.
function enteroPositivo(env, nombre, defecto) {
  const texto = recortada(env[nombre]);
  if (texto === undefined) return { ok: true, valor: defecto };
  if (!/^[1-9]\d*$/.test(texto)) return { ok: false, motivo: `${nombre} debe ser un entero positivo` };
  return { ok: true, valor: parseInt(texto, 10) };
}

function leerEntorno(env = process.env) {
  const faltantes = faltantesDe(env, [...CONEXION, ...PROPIAS]);
  if (faltantes.length > 0) return { ok: false, motivo: `Faltan variables: ${faltantes.join(', ')}` };

  const secreto = env.VELITAS_JWT_SECRET;
  if (OTROS_SECRETOS.some((n) => env[n] === secreto)) {
    return { ok: false, motivo: 'VELITAS_JWT_SECRET debe ser distinto de los demás secretos JWT' };
  }

  const fotosPath = resolverFotosPath(recortada(env.VELITAS_FOTOS_PATH));
  if (!fotosPath) return { ok: false, motivo: 'VELITAS_FOTOS_PATH no puede estar dentro de uploads/ (es público)' };

  const porDocumento = enteroPositivo(env, 'VELITAS_MAX_POR_DOCUMENTO', 5);
  if (!porDocumento.ok) return porDocumento;
  const limite = enteroPositivo(env, 'VELITAS_LIMITE_REGISTROS', 30);
  if (!limite.ok) return limite;

  return {
    ok: true,
    config: {
      abiertas: recortada(env.VELITAS_REGISTROS_ABIERTAS) !== 'false',
      versionPolitica: recortada(env.VELITAS_VERSION_POLITICA),
      origenes: (recortada(env.VELITAS_ORIGENES) ?? 'https://losolivoscucuta.com')
        .split(',').map((o) => o.trim()).filter(Boolean),
      fotosPath,
      panel: { usuario: recortada(env.VELITAS_PANEL_USUARIO), clave: env.VELITAS_PANEL_CLAVE },
      jwtSecret: secreto,
      // El panel se usa durante toda la noche del evento: una sesión dura 12 horas.
      jwtExpires: '12h',
      maxPorDocumento: porDocumento.valor,
      limiteRegistros: limite.valor,
      db: leerConexion(env).db,
    },
  };
}

module.exports = { leerEntorno, leerConexion };
