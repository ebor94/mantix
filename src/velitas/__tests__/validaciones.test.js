const { validarRegistro, validarEncuadre, MENSAJES } = require('../dominio/validaciones');

const VALIDO = {
  nombre_completo: '  Ana   Pérez ', documento: '1.090.123.456', telefono: '+57 300 123 4567', correo: ' Ana.Perez@Correo.CO ',
  nombre_ser_querido: 'José Pérez', acepta_politica: 'true', version_politica: 'v1', utm_source: 'facebook',
};
const validar = (cambios = {}, hayFoto = true) => validarRegistro({ ...VALIDO, ...cambios }, { versionPolitica: 'v1', hayFoto });

test('acepta un registro completo y normaliza los campos', () => {
  const v = validar();
  expect(v.ok).toBe(true);
  expect(v.datos).toMatchObject({
    nombre_completo: 'Ana Pérez', documento: '1090123456', telefono: '3001234567', correo: 'ana.perez@correo.co',
    nombre_ser_querido: 'José Pérez', version_politica: 'v1',
  });
  expect(v.datos.utm).toEqual({ utm_source: 'facebook', utm_medium: null, utm_campaign: null, utm_content: null, fbclid: null });
});

test('documento admite pasaporte y rechaza lo demasiado corto', () => {
  expect(validar({ documento: 'ab-12345' }).datos.documento).toBe('AB12345');
  expect(validar({ documento: 'ab-12345' }).ok).toBe(true);
  expect(validar({ documento: '123' }).errores.documento).toBe(MENSAJES.documento);
});

test('teléfono: celular o fijo de 10 dígitos', () => {
  expect(validar({ telefono: '6075712345' }).ok).toBe(true);
  expect(validar({ telefono: '5712345' }).errores.telefono).toBe(MENSAJES.telefono);
});

test('reporta cada campo faltante, la foto y la autorización', () => {
  const v = validarRegistro({}, { versionPolitica: 'v1', hayFoto: false });
  expect(Object.keys(v.errores).sort()).toEqual(
    ['acepta_politica', 'correo', 'documento', 'foto', 'nombre_completo', 'nombre_ser_querido', 'telefono'],
  );
});

test('una versión de política distinta pide recargar', () => {
  expect(validar({ version_politica: 'vieja' }).errores.acepta_politica).toBe(MENSAJES.politicaVersion);
});

test('campos que no son texto se tratan como vacíos', () => {
  expect(validar({ nombre_completo: ['Ana', 'Pérez'] }).errores.nombre_completo).toBe(MENSAJES.nombre_completo);
});

test('encuadre: dentro de los límites se redondea a centésimas; null es automático', () => {
  expect(validarEncuadre({ zoom: 0.3, x: 0, y: 100 })).toEqual({ ok: true, encuadre: { zoom: 0.3, x: 0, y: 100 } });
  expect(validarEncuadre({ zoom: 4.999, x: 33.333, y: 50 }).encuadre).toEqual({ zoom: 5, x: 33.33, y: 50 });
  expect(validarEncuadre(null)).toEqual({ ok: true, encuadre: null });
  for (const malo of [undefined, [], {}, { zoom: 0.29, x: 1, y: 1 }, { zoom: 5.1, x: 1, y: 1 }, { zoom: 2, x: -1, y: 1 }, { zoom: 2, x: 1, y: NaN }]) {
    expect(validarEncuadre(malo).ok).toBe(false);
  }
});

test('correo: obligatorio y con forma de correo', () => {
  for (const malo of ['', 'ana', 'ana@correo', 'ana @correo.co', 'ana@correo.c', `${'a'.repeat(141)}@correo.co`]) {
    expect(validar({ correo: malo }).errores.correo).toBe(MENSAJES.correo);
  }
  expect(validar({ correo: 'ana+velitas@sub.correo.com.co' }).ok).toBe(true);
});
