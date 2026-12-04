const fs = require('fs');
const os = require('os');
const path = require('path');
const { crearServicioCorreo } = require('../services/correo.service');
const { CONFIG } = require('../testing/appPrueba');

const CON_N8N = { ...CONFIG, correo: { canal: 'n8n', url: 'http://n8n/webhook', secreto: 's' }, urlApi: 'https://api.test/v1' };
const TOKEN = 'a'.repeat(32);
const ENCUADRE = { zoom: 2, x: 50, y: 80 };
let dir;
let archivo;

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'velitas-correo-'));
  archivo = path.join(dir, 'f.jpg');
  fs.writeFileSync(archivo, 'jpg');
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

function montar({ config = CON_N8N, reservado = true, notificar, componer } = {}) {
  const deps = {
    repo: {
      reservarCorreo: jest.fn(async () => reservado),
      paraCorreo: jest.fn(async () => ({
        nombre: 'Ana Pérez', correo: 'ana@correo.co', serQuerido: 'José Pérez', token: TOKEN,
        foto_ruta: 'f.jpg', ancho: 900, alto: 1200, encuadre: ENCUADRE,
      })),
      marcarCorreo: jest.fn(async () => {}),
    },
    fotos: { ruta: jest.fn(() => archivo) },
    notificar: notificar || jest.fn(async () => ({ enviado: true, error: null })),
    componer: componer || jest.fn(async () => Buffer.from('imagen')),
    logger: { error: jest.fn() },
  };
  return { servicio: crearServicioCorreo({ ...deps, obtenerConfig: () => config }), ...deps };
}

test('al aprobar envía a n8n la foto con el encuadre revisado, el enlace y el evento', async () => {
  const { servicio, repo, notificar, componer } = montar();
  expect(await servicio.enviarRecordatorio(7)).toEqual({ enviado: true, error: null });
  expect(repo.reservarCorreo).toHaveBeenCalledWith(7);
  expect(componer).toHaveBeenCalledWith({ jpg: Buffer.from('jpg'), ancho: 900, alto: 1200, nombre: 'José Pérez', encuadre: ENCUADRE });
  expect(notificar).toHaveBeenCalledWith(CON_N8N.correo, expect.objectContaining({
    nombre: 'Ana Pérez', correo: 'ana@correo.co', serQuerido: 'José Pérez',
    imagenUrl: `https://api.test/v1/recuerdos/${TOKEN}.jpg`,
    imagen: Buffer.from('imagen').toString('base64'),
    evento: expect.objectContaining({ titulo: 'Noche de Velitas' }),
  }));
  expect(repo.marcarCorreo).toHaveBeenCalledWith(7, { enviado: true, error: null });
});

test('ya enviado, sin correo o no aprobada (no se pudo reservar): no envía', async () => {
  const { servicio, notificar, repo } = montar({ reservado: false });
  await servicio.enviarRecordatorio(7);
  expect(notificar).not.toHaveBeenCalled();
  expect(repo.marcarCorreo).not.toHaveBeenCalled();
});

test('sin canal no toca nada', async () => {
  const { servicio, repo } = montar({ config: CONFIG });
  await servicio.enviarRecordatorio(7);
  expect(repo.reservarCorreo).not.toHaveBeenCalled();
});

test('un fallo no lanza y libera la reserva con el error (se reintenta al volver a aprobar)', async () => {
  const { servicio, repo } = montar({ notificar: jest.fn(async () => ({ enviado: false, error: 'Gmail falló' })) });
  expect(await servicio.enviarRecordatorio(7)).toEqual({ enviado: false, error: 'Gmail falló' });
  expect(repo.marcarCorreo).toHaveBeenCalledWith(7, { enviado: false, error: 'Gmail falló' });
  const r2 = montar({ componer: jest.fn(async () => { throw new Error('sharp'); }) });
  expect(await r2.servicio.enviarRecordatorio(7)).toEqual({ enviado: false, error: 'sharp' });
});
