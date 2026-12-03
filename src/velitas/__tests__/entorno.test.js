const path = require('path');
const { leerEntorno } = require('../config/entorno');

const BASE = {
  DB_HOST: 'h', DB_USER: 'u', DB_PASSWORD: 'p',
  VELITAS_PANEL_USUARIO: 'panel', VELITAS_PANEL_CLAVE: 'c', VELITAS_JWT_SECRET: 's-velitas', VELITAS_VERSION_POLITICA: 'v1',
};

test('con lo mínimo da valores por defecto', () => {
  const e = leerEntorno(BASE);
  expect(e.ok).toBe(true);
  expect(e.config).toMatchObject({
    abiertas: true, versionPolitica: 'v1', origenes: ['https://losolivoscucuta.com'], maxPorDocumento: 5, limiteRegistros: 30,
  });
  expect(e.config.fotosPath.endsWith(path.join('datos', 'velitas', 'fotos'))).toBe(true);
});

test('faltan variables obligatorias', () => {
  const { VELITAS_JWT_SECRET, ...sin } = BASE;
  expect(leerEntorno(sin)).toEqual({ ok: false, motivo: 'Faltan variables: VELITAS_JWT_SECRET' });
});

test('el secreto no puede repetir otro secreto JWT', () => {
  expect(leerEntorno({ ...BASE, JWT_SECRET: 's-velitas' }).ok).toBe(false);
});

test('las fotos no pueden quedar en uploads/', () => {
  expect(leerEntorno({ ...BASE, VELITAS_FOTOS_PATH: 'uploads/velitas' }).ok).toBe(false);
});

test('números inválidos invalidan la configuración', () => {
  expect(leerEntorno({ ...BASE, VELITAS_MAX_POR_DOCUMENTO: '0' }).ok).toBe(false);
  expect(leerEntorno({ ...BASE, VELITAS_LIMITE_REGISTROS: 'diez' }).ok).toBe(false);
  expect(leerEntorno({ ...BASE, VELITAS_MAX_POR_DOCUMENTO: '3' }).config.maxPorDocumento).toBe(3);
});

test('cierre manual y varios orígenes', () => {
  const e = leerEntorno({ ...BASE, VELITAS_REGISTROS_ABIERTAS: 'false', VELITAS_ORIGENES: 'https://a.co, https://b.co' });
  expect(e.config.abiertas).toBe(false);
  expect(e.config.origenes).toEqual(['https://a.co', 'https://b.co']);
});
