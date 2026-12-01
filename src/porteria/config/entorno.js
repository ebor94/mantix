// Lectura y validación de las variables del módulo Portería. Nunca lanza: si algo falta, el router
// responde 503 y Mantix sigue arrancando. La conexión reutiliza las DB_* de Mantix (misma base).

const vacia = (v) => v === undefined || v === null || String(v).trim() === '';

const CONEXION = ['DB_HOST', 'DB_USER', 'DB_PASSWORD'];
const PROPIAS = ['PORTERIA_JWT_SECRET', 'LDAP_GROUP_PORTERIA_GUARDA', 'LDAP_GROUP_PORTERIA_ADMIN'];
const OTROS_SECRETOS = ['JWT_SECRET', 'IDENTIDAD_JWT_SECRET', 'TRK_JWT_SECRET'];

const recortada = (v) => (vacia(v) ? undefined : String(v).trim());
const DURACION = /^([1-9]\d*)(s|m|h|d)?$/;

const faltantesDe = (env, nombres) => nombres.filter((n) => vacia(env[n]));

/** Solo la conexión (la usa también `npm run porteria:migrate`). */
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

function leerEntorno(env = process.env) {
  const faltantes = faltantesDe(env, [...CONEXION, ...PROPIAS]);
  if (faltantes.length > 0) return { ok: false, motivo: `Faltan variables: ${faltantes.join(', ')}` };

  const secreto = env.PORTERIA_JWT_SECRET;
  if (OTROS_SECRETOS.some((n) => env[n] === secreto)) {
    return { ok: false, motivo: 'PORTERIA_JWT_SECRET debe ser distinto de JWT_SECRET, IDENTIDAD_JWT_SECRET y TRK_JWT_SECRET' };
  }

  const expira = recortada(env.PORTERIA_JWT_EXPIRES) ?? '12h';
  if (!DURACION.test(expira)) return { ok: false, motivo: 'PORTERIA_JWT_EXPIRES inválido (usa p. ej. 12h)' };

  return {
    ok: true,
    advertencia: secreto.length < 32 ? 'PORTERIA_JWT_SECRET tiene menos de 32 caracteres' : null,
    config: {
      jwtSecret: secreto,
      jwtExpires: /^\d+$/.test(expira) ? Number(expira) : expira, // un texto sin unidad lo leería jsonwebtoken como ms
      grupos: {
        guarda: recortada(env.LDAP_GROUP_PORTERIA_GUARDA),
        admin: recortada(env.LDAP_GROUP_PORTERIA_ADMIN),
        adminGeneral: recortada(env.LDAP_GROUP_ADMIN) ?? null,
      },
      db: leerConexion(env).db,
    },
  };
}

/**
 * Grupos del AD cuyos miembros son conductores: los dos de H360 y, opcional, uno propio de Portería
 * para quien solo conduce (así no recibe permisos de H360).
 */
function gruposConductores(env = process.env) {
  return ['LDAP_GROUP_ASIST_TANATOLOGO', 'LDAP_GROUP_ASISTENTE', 'LDAP_GROUP_PORTERIA_CONDUCTOR']
    .map((n) => recortada(env[n]))
    .filter(Boolean);
}

module.exports = { leerEntorno, leerConexion, gruposConductores };
