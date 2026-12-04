const VelitasError = require('../utils/VelitasError');
const { crearServicioRegistro } = require('../services/registrar.service');
const { CONFIG } = require('../testing/appPrueba');

const CUERPO = {
  nombre_completo: 'Ana Pérez', documento: '1090123456', telefono: '3001234567', correo: 'ana@correo.co',
  nombre_ser_querido: 'José Pérez', acepta_politica: 'true', version_politica: 'v-prueba',
};
const sinLimite = { ejecutar: (t) => t() };

function montar({ config = CONFIG, repo = {}, fotos = {} } = {}) {
  const deps = {
    repo: { contarPorDocumento: jest.fn(async () => 0), crear: jest.fn(async () => 7), ...repo },
    fotos: {
      procesar: jest.fn(async () => ({ jpg: Buffer.from('jpg'), ancho: 900, alto: 1200 })),
      guardar: jest.fn(async () => ({ nombre: 'f.jpg', bytes: 3 })),
      borrar: jest.fn(async () => {}),
      ...fotos,
    },
  };
  const servicio = crearServicioRegistro({ ...deps, obtenerConfig: () => config, limitador: sinLimite });
  return { servicio, ...deps };
}

test('registra con la foto procesada y queda pendiente (lo decide la tabla)', async () => {
  const { servicio, repo, fotos } = montar();
  const r = await servicio.registrar({ cuerpo: CUERPO, archivo: Buffer.from('x'), ip: '1.1.1.1', userAgent: 'UA' });
  expect(r).toEqual({ id: 7 });
  expect(fotos.guardar).toHaveBeenCalledWith({ jpg: Buffer.from('jpg'), ancho: 900, alto: 1200 });
  expect(repo.crear).toHaveBeenCalledWith(expect.objectContaining({
    documento: '1090123456', nombre_ser_querido: 'José Pérez', foto_ruta: 'f.jpg', foto_bytes: 3,
    foto_ancho: 900, foto_alto: 1200, ip: '1.1.1.1', user_agent: 'UA', correo: 'ana@correo.co',
    recuerdo_token: expect.stringMatching(/^[0-9a-f]{32}$/),
  }));
});

test('cerrado: 403 sin tocar nada', async () => {
  const { servicio, fotos } = montar({ config: { ...CONFIG, abiertas: false } });
  await expect(servicio.registrar({ cuerpo: CUERPO, archivo: Buffer.from('x') })).rejects.toMatchObject({ statusCode: 403, motivo: 'CERRADAS' });
  expect(fotos.procesar).not.toHaveBeenCalled();
});

test('sin foto: 422 en el campo foto', async () => {
  const { servicio } = montar();
  await expect(servicio.registrar({ cuerpo: CUERPO })).rejects.toMatchObject({ statusCode: 422, errores: { foto: expect.any(String) } });
});

test('tope por documento: 409 en el campo documento, antes de procesar la foto', async () => {
  const { servicio, fotos } = montar({ repo: { contarPorDocumento: jest.fn(async () => 5) } });
  await expect(servicio.registrar({ cuerpo: CUERPO, archivo: Buffer.from('x') }))
    .rejects.toMatchObject({ statusCode: 409, motivo: 'LIMITE_DOCUMENTO', errores: { documento: expect.stringContaining('5 seres queridos') } });
  expect(fotos.procesar).not.toHaveBeenCalled();
});

test('foto ilegible: 422 en el campo foto', async () => {
  const { servicio } = montar({ fotos: { procesar: jest.fn(async () => { throw new VelitasError(422, 'FOTO_INVALIDA', 'ilegible'); }) } });
  await expect(servicio.registrar({ cuerpo: CUERPO, archivo: Buffer.from('x') }))
    .rejects.toMatchObject({ statusCode: 422, errores: { foto: 'ilegible' } });
});

test('si falla la inserción borra la foto guardada', async () => {
  const { servicio, fotos } = montar({ repo: { crear: jest.fn(async () => { throw new Error('bd'); }) } });
  await expect(servicio.registrar({ cuerpo: CUERPO, archivo: Buffer.from('x') })).rejects.toThrow('bd');
  expect(fotos.borrar).toHaveBeenCalledWith(['f.jpg']);
});

