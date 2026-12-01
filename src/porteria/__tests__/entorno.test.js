// src/porteria/__tests__/entorno.test.js
const { leerEntorno, leerConexion, gruposConductores } = require('../config/entorno');

const base = () => ({
  DB_HOST: 'h', DB_USER: 'u', DB_PASSWORD: 'p',
  PORTERIA_JWT_SECRET: 'x'.repeat(40),
  LDAP_GROUP_PORTERIA_GUARDA: 'PorteriaGuardas',
  LDAP_GROUP_PORTERIA_ADMIN: 'PorteriaAdmins',
});

describe('leerConexion', () => {
  test('usa las DB_* de Mantix con valores por defecto de puerto y base', () => {
    expect(leerConexion(base())).toEqual({
      ok: true, db: { host: 'h', port: 3306, user: 'u', password: 'p', database: 'serfuweb' },
    });
  });
  test('reporta las variables de conexión que faltan', () => {
    const r = leerConexion({ DB_HOST: 'h' });
    expect(r.ok).toBe(false);
    expect(r.motivo).toBe('Faltan variables: DB_USER, DB_PASSWORD');
  });
});

describe('leerEntorno', () => {
  test('configuración completa', () => {
    const r = leerEntorno({ ...base(), DB_PORT: '3310', DB_NAME: 'otra', LDAP_GROUP_ADMIN: 'Admins' });
    expect(r).toEqual({
      ok: true,
      advertencia: null,
      config: {
        jwtSecret: 'x'.repeat(40),
        jwtExpires: '12h',
        grupos: { guarda: 'PorteriaGuardas', admin: 'PorteriaAdmins', adminGeneral: 'Admins' },
        db: { host: 'h', port: 3310, user: 'u', password: 'p', database: 'otra' },
      },
    });
  });
  test('sin LDAP_GROUP_ADMIN el admin general queda en null y respeta PORTERIA_JWT_EXPIRES', () => {
    const r = leerEntorno({ ...base(), PORTERIA_JWT_EXPIRES: '8h' });
    expect(r.config.grupos.adminGeneral).toBeNull();
    expect(r.config.jwtExpires).toBe('8h');
  });
  test.each(['PORTERIA_JWT_SECRET', 'LDAP_GROUP_PORTERIA_GUARDA', 'LDAP_GROUP_PORTERIA_ADMIN', 'DB_HOST'])(
    'falta %s → deshabilitado', (variable) => {
      const env = { ...base(), [variable]: '   ' };
      const r = leerEntorno(env);
      expect(r.ok).toBe(false);
      expect(r.motivo).toContain(variable);
    });
  test.each(['JWT_SECRET', 'IDENTIDAD_JWT_SECRET', 'TRK_JWT_SECRET'])(
    'secreto igual a %s → deshabilitado', (otro) => {
      const env = { ...base(), [otro]: 'x'.repeat(40) };
      expect(leerEntorno(env)).toEqual({
        ok: false,
        motivo: 'PORTERIA_JWT_SECRET debe ser distinto de JWT_SECRET, IDENTIDAD_JWT_SECRET y TRK_JWT_SECRET',
      });
    });
  test('recorta los nombres de grupo y PORTERIA_JWT_EXPIRES', () => {
    const r = leerEntorno({
      ...base(),
      LDAP_GROUP_PORTERIA_GUARDA: ' PorteriaGuardas ',
      LDAP_GROUP_PORTERIA_ADMIN: 'PorteriaAdmins\t',
      LDAP_GROUP_ADMIN: ' Admins ',
      PORTERIA_JWT_EXPIRES: ' 8h ',
    });
    expect(r.config.grupos).toEqual({ guarda: 'PorteriaGuardas', admin: 'PorteriaAdmins', adminGeneral: 'Admins' });
    expect(r.config.jwtExpires).toBe('8h');
  });
  test.each(['3600', '30s', '15m', '12h', '7d'])('PORTERIA_JWT_EXPIRES %p es válido', (v) => {
    expect(leerEntorno({ ...base(), PORTERIA_JWT_EXPIRES: v }).ok).toBe(true);
  });
  test('un entero de segundos pasa como número (jsonwebtoken lo leería como ms si fuera texto)', () => {
    expect(leerEntorno({ ...base(), PORTERIA_JWT_EXPIRES: '3600' }).config.jwtExpires).toBe(3600);
  });
  test.each(['abc', '0', '0h', '-5', '-1h', '1.5h', '12 horas', 'h', '1w'])('PORTERIA_JWT_EXPIRES %p es inválido', (v) => {
    expect(leerEntorno({ ...base(), PORTERIA_JWT_EXPIRES: v })).toEqual({
      ok: false, motivo: 'PORTERIA_JWT_EXPIRES inválido (usa p. ej. 12h)',
    });
  });
  test('secreto corto solo advierte', () => {
    const r = leerEntorno({ ...base(), PORTERIA_JWT_SECRET: 'corto' });
    expect(r.ok).toBe(true);
    expect(r.advertencia).toBe('PORTERIA_JWT_SECRET tiene menos de 32 caracteres');
  });
});

describe('gruposConductores', () => {
  test('junta los dos grupos de H360 y el grupo propio de conductores de Portería, sin vacíos', () => {
    expect(gruposConductores({
      LDAP_GROUP_ASIST_TANATOLOGO: 'Tanatologos', LDAP_GROUP_ASISTENTE: ' Asistentes ', LDAP_GROUP_PORTERIA_CONDUCTOR: 'Porteria-Conductores',
    })).toEqual(['Tanatologos', 'Asistentes', 'Porteria-Conductores']);
  });

  test('el grupo de conductores es opcional', () => {
    expect(gruposConductores({ LDAP_GROUP_ASIST_TANATOLOGO: 'Tanatologos', LDAP_GROUP_ASISTENTE: 'Asistentes', LDAP_GROUP_PORTERIA_CONDUCTOR: '  ' }))
      .toEqual(['Tanatologos', 'Asistentes']);
    expect(gruposConductores({})).toEqual([]);
  });
});
