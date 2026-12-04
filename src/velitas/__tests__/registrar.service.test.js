const VelitasError = require('../utils/VelitasError');
const { crearServicioRegistro } = require('../services/registrar.service');
const { CONFIG } = require('../testing/appPrueba');

const CUERPO = {
  nombre_completo: 'Ana Pérez', documento: '1090123456', telefono: '3001234567', correo: 'ana@correo.co',
  nombre_ser_querido: 'José Pérez', acepta_politica: 'true', version_politica: 'v-prueba',
};
const sinLimite = { ejecutar: (t) => t() };

function montar({ config = CONFIG, repo = {}, fotos = {}, notificar, componer } = {}) {
  const deps = {
    repo: {
      contarPorDocumento: jest.fn(async () => 0), crear: jest.fn(async () => 7), marcarCorreo: jest.fn(async () => {}), ...repo,
    },
    notificar: notificar || jest.fn(async () => ({ enviado: true, error: null })),
    componer: componer || jest.fn(async () => Buffer.from('imagen')),
    logger: { error: jest.fn() },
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
  expect(r).toEqual({ id: 7, aviso: expect.objectContaining({ id: 7, correo: 'ana@correo.co', serQuerido: 'José Pérez' }) });
  expect(r.aviso.token).toMatch(/^[0-9a-f]{32}$/);
  expect(fotos.guardar).toHaveBeenCalledWith({ jpg: Buffer.from('jpg'), ancho: 900, alto: 1200 });
  expect(repo.crear).toHaveBeenCalledWith(expect.objectContaining({
    documento: '1090123456', nombre_ser_querido: 'José Pérez', foto_ruta: 'f.jpg', foto_bytes: 3,
    foto_ancho: 900, foto_alto: 1200, ip: '1.1.1.1', user_agent: 'UA', correo: 'ana@correo.co',
    recuerdo_token: r.aviso.token,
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

describe('correo de recordatorio', () => {
  const CON_N8N = { ...CONFIG, correo: { canal: 'n8n', url: 'http://n8n/webhook', secreto: 's' }, urlApi: 'https://api.test/v1' };
  const AVISO = { id: 7, token: 'a'.repeat(32), correo: 'ana@correo.co', nombre: 'Ana Pérez', serQuerido: 'José Pérez', jpg: Buffer.from('jpg'), ancho: 900, alto: 1200 };

  test('envía a n8n la imagen en el marco, el enlace y el evento, y lo anota', async () => {
    const { servicio, notificar, componer, repo } = montar({ config: CON_N8N });
    expect(await servicio.notificarRegistro(AVISO)).toEqual({ enviado: true, error: null });
    expect(componer).toHaveBeenCalledWith({ jpg: AVISO.jpg, ancho: 900, alto: 1200, nombre: 'José Pérez' });
    expect(notificar).toHaveBeenCalledWith(CON_N8N.correo, expect.objectContaining({
      nombre: 'Ana Pérez', correo: 'ana@correo.co', serQuerido: 'José Pérez',
      imagenUrl: `https://api.test/v1/recuerdos/${'a'.repeat(32)}.jpg`,
      imagen: Buffer.from('imagen').toString('base64'),
      evento: expect.objectContaining({ titulo: 'Noche de Velitas', lugar: expect.any(String) }),
    }));
    expect(repo.marcarCorreo).toHaveBeenCalledWith(7, { enviado: true, error: null });
  });

  test('sin canal no hace nada', async () => {
    const { servicio, notificar, repo } = montar();
    await servicio.notificarRegistro(AVISO);
    expect(notificar).not.toHaveBeenCalled();
    expect(repo.marcarCorreo).not.toHaveBeenCalled();
  });

  test('un fallo al dibujar o enviar no lanza y queda anotado', async () => {
    const { servicio, repo } = montar({ config: CON_N8N, componer: jest.fn(async () => { throw new Error('sharp'); }) });
    expect(await servicio.notificarRegistro(AVISO)).toEqual({ enviado: false, error: 'sharp' });
    expect(repo.marcarCorreo).toHaveBeenCalledWith(7, { enviado: false, error: 'sharp' });
  });
});
