// Flujo completo contra MySQL de prueba (npm run velitas:db:test): registro → pendiente → aprobación →
// pantalla → rechazo. Fotos reales procesadas con Sharp en una carpeta temporal.
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const request = require('supertest');
const { servir, cerrarServidores } = require('../../testing/servidorPrueba');
const { crearBdDePrueba, abrirConexion } = require('../testing/bd');
const { crearRouterVelitas } = require('../routes');
const { CONFIG, ORIGEN } = require('../testing/appPrueba');
const { aplicarMigraciones } = require('../scripts/migrador');
const img = require('../testing/imagenes');

jest.mock('../../utils/logger', () => ({ error: jest.fn(), warn: jest.fn(), info: jest.fn() }));

const API = '/api/velitas/v1';
let bd;
let dir;
let app;

beforeAll(() => { bd = crearBdDePrueba(); });
afterAll(async () => { await bd.cerrar(); });
beforeEach(async () => {
  await bd.obtener().query('DELETE FROM velitas_registros');
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'velitas-int-'));
  const config = { ...CONFIG, fotosPath: dir, maxPorDocumento: 2 };
  app = express();
  app.use(express.json());
  app.use(API, crearRouterVelitas({ bd, obtenerConfig: () => config }));
});
afterEach(async () => {
  await cerrarServidores();
  fs.rmSync(dir, { recursive: true, force: true });
});

const cliente = async () => request(await servir(app));
async function registrar({ documento = '1090123456', serQuerido = 'José Pérez', foto } = {}) {
  return (await cliente()).post(`${API}/registros`).set('Origin', ORIGEN)
    .field('nombre_completo', 'Ana Pérez').field('documento', documento).field('telefono', '3001234567')
    .field('correo', 'Ana@Correo.co')
    .field('nombre_ser_querido', serQuerido).field('acepta_politica', 'true').field('version_politica', 'v-prueba')
    .field('utm_source', 'facebook')
    .attach('foto', foto || await img.jpg(900, 1200), { filename: 'f.jpg', contentType: 'image/jpeg' });
}
async function token() {
  const r = await (await cliente()).post(`${API}/panel/login`).set('Origin', ORIGEN).send({ usuario: 'panel', clave: 'clave-de-prueba' });
  return r.body.data.token;
}
const conToken = async (t) => {
  const c = await cliente();
  return {
    get: (ruta) => c.get(`${API}${ruta}`).set('Authorization', `Bearer ${t}`),
    estado: (id, estado) => c.patch(`${API}/panel/registros/${id}`).set('Authorization', `Bearer ${t}`).send({ estado }),
    encuadre: (id, encuadre) => c.put(`${API}/panel/registros/${id}/encuadre`).set('Authorization', `Bearer ${t}`)
      .send({ encuadre }),
  };
};
const pantalla = async () => (await (await cliente()).get(`${API}/pantalla/fotos`)).body.data;

test('un registro queda pendiente y no sale en pantalla hasta aprobarlo', async () => {
  expect((await registrar()).status).toBe(201);

  const t = await token();
  const panel = await (await conToken(t)).get('/panel/registros');
  expect(panel.body.data.totales).toEqual({ pendiente: 1, aprobada: 0, rechazada: 0 });
  const [registro] = panel.body.data.registros;
  expect(registro).toMatchObject({
    nombre_completo: 'Ana Pérez', documento: '1090123456', telefono: '3001234567', correo: 'ana@correo.co', nombre_ser_querido: 'José Pérez',
    foto_ancho: 900, foto_alto: 1200, estado: 'pendiente', utm_source: 'facebook', encuadre: null,
  });
  expect(fs.readdirSync(dir)).toHaveLength(1);

  // Pendiente: ni en la lista ni la foto.
  expect(await pantalla()).toEqual([]);
  expect((await (await cliente()).get(`${API}/pantalla/fotos/${registro.id}`)).status).toBe(404);
  // El panel sí la ve.
  expect((await (await conToken(t)).get(`/panel/fotos/${registro.id}`)).status).toBe(200);

  // Aprobada: aparece solo con el nombre del ser querido y la foto se sirve.
  expect((await (await conToken(t)).estado(registro.id, 'aprobada')).status).toBe(200);
  expect(await pantalla()).toEqual([{
    id: registro.id, nombre: 'José Pérez', ancho: 900, alto: 1200, encuadre: null, version: expect.stringMatching(/^[0-9a-f]{8}$/),
  }]);
  const foto = await (await cliente()).get(`${API}/pantalla/fotos/${registro.id}`);
  expect(foto.status).toBe(200);
  expect(foto.headers['content-type']).toBe('image/jpeg');

  // Rechazada después: sale de la pantalla.
  await (await conToken(t)).estado(registro.id, 'rechazada');
  expect(await pantalla()).toEqual([]);
  expect((await (await cliente()).get(`${API}/pantalla/fotos/${registro.id}`)).status).toBe(404);
});

test('el encuadre ajustado en el panel llega a la pantalla y se puede volver al automático', async () => {
  await registrar();
  const t = await token();
  const [{ id }] = (await (await conToken(t)).get('/panel/registros')).body.data.registros;
  expect((await (await conToken(t)).encuadre(id, { zoom: 2.5, x: 48.25, y: 80 })).status).toBe(200);
  await (await conToken(t)).estado(id, 'aprobada');

  const [enPanel] = (await (await conToken(t)).get('/panel/registros')).body.data.registros;
  expect(enPanel.encuadre).toEqual({ zoom: 2.5, x: 48.25, y: 80 });
  expect((await pantalla())[0].encuadre).toEqual({ zoom: 2.5, x: 48.25, y: 80 });

  await (await conToken(t)).encuadre(id, null);
  expect((await pantalla())[0].encuadre).toBeNull();
  expect((await (await conToken(t)).encuadre(999999, null)).status).toBe(404);
});

test('la pantalla las entrega en el orden en que se aprobaron', async () => {
  await registrar({ serQuerido: 'Primero' });
  await registrar({ documento: '222222', serQuerido: 'Segundo' });
  const t = await token();
  const { registros } = (await (await conToken(t)).get('/panel/registros')).body.data;
  const id = (n) => registros.find((r) => r.nombre_ser_querido === n).id;
  await (await conToken(t)).estado(id('Segundo'), 'aprobada');
  await (await conToken(t)).estado(id('Primero'), 'aprobada');
  expect((await pantalla()).map((f) => f.nombre)).toEqual(['Segundo', 'Primero']);
});

test('una misma persona puede registrar varios seres queridos hasta el tope', async () => {
  expect((await registrar({ serQuerido: 'Uno' })).status).toBe(201);
  expect((await registrar({ serQuerido: 'Dos' })).status).toBe(201);
  const r = await registrar({ serQuerido: 'Tres' });
  expect(r.status).toBe(409);
  expect(r.body.errores.documento).toMatch(/2 seres queridos/);
  expect(fs.readdirSync(dir)).toHaveLength(2);
});

test('una foto ilegible no deja registro ni archivo', async () => {
  const r = await registrar({ foto: Buffer.from('no soy una foto') });
  expect(r.status).toBe(422);
  expect(r.body.errores.foto).toBeDefined();
  const [[{ n }]] = await bd.obtener().query('SELECT COUNT(*) AS n FROM velitas_registros');
  expect(Number(n)).toBe(0);
  expect(fs.readdirSync(dir)).toHaveLength(0);
});

test('las migraciones son idempotentes', async () => {
  const conn = await abrirConexion();
  try {
    expect(await aplicarMigraciones(conn)).toEqual([]);
  } finally {
    await conn.end();
  }
});

test('el enlace del correo dibuja la foto en el marco, aunque siga pendiente', async () => {
  await registrar();
  const [[{ recuerdo_token: tokenRecuerdo }]] = await bd.obtener().query('SELECT recuerdo_token FROM velitas_registros');
  expect(tokenRecuerdo).toMatch(/^[0-9a-f]{32}$/);
  const r = await (await cliente()).get(`${API}/recuerdos/${tokenRecuerdo}.jpg`).buffer(true)
    .parse((res, fin) => { const partes = []; res.on('data', (p) => partes.push(p)); res.on('end', () => fin(null, Buffer.concat(partes))); });
  expect(r.status).toBe(200);
  const sharp = require('sharp');
  expect(await sharp(r.body).metadata()).toMatchObject({ format: 'jpeg', width: 1200, height: 675 });
  expect((await (await cliente()).get(`${API}/recuerdos/${'0'.repeat(32)}.jpg`)).status).toBe(404);
});

test('el correo sale al aprobar, una sola vez, con el encuadre ajustado; si falla se reintenta', async () => {
  const notificar = jest.fn(async () => ({ enviado: true, error: null }));
  const componer = jest.fn(async () => Buffer.from('img'));
  const config = { ...CONFIG, fotosPath: dir, correo: { canal: 'n8n', url: 'http://n8n', secreto: 's' }, urlApi: 'https://api.test' };
  app = express();
  app.use(express.json());
  app.use(API, crearRouterVelitas({ bd, obtenerConfig: () => config, notificar, componer }));
  const esperar = () => new Promise((r) => { setTimeout(r, 150); });
  const correoDe = async (id) => (await bd.obtener().query('SELECT correo_enviado_at, correo_error FROM velitas_registros WHERE id = ?', [id]))[0][0];

  await registrar();
  await esperar();
  expect(notificar).not.toHaveBeenCalled(); // registrar no envía

  const t = await token();
  const [{ id }] = (await (await conToken(t)).get('/panel/registros')).body.data.registros;
  await (await conToken(t)).encuadre(id, { zoom: 2, x: 50, y: 85 });
  await (await conToken(t)).estado(id, 'aprobada');
  await esperar();
  expect(notificar).toHaveBeenCalledTimes(1);
  expect(notificar.mock.calls[0][1]).toMatchObject({ correo: 'ana@correo.co', serQuerido: 'José Pérez' });
  expect(componer.mock.calls[0][0].encuadre).toEqual({ zoom: 2, x: 50, y: 85 });
  expect((await correoDe(id)).correo_enviado_at).not.toBeNull();

  // Desaprobar y volver a aprobar no repite el correo.
  await (await conToken(t)).estado(id, 'pendiente');
  await (await conToken(t)).estado(id, 'aprobada');
  await esperar();
  expect(notificar).toHaveBeenCalledTimes(1);

  // Un envío fallido queda anotado y se reintenta en la siguiente aprobación.
  await registrar({ documento: '333333', serQuerido: 'Otra' });
  const otro = (await (await conToken(t)).get('/panel/registros')).body.data.registros.find((r) => r.nombre_ser_querido === 'Otra').id;
  notificar.mockResolvedValueOnce({ enviado: false, error: 'Gmail falló' });
  await (await conToken(t)).estado(otro, 'aprobada');
  await esperar();
  expect(await correoDe(otro)).toEqual({ correo_enviado_at: null, correo_error: 'Gmail falló' });
  await (await conToken(t)).estado(otro, 'pendiente');
  await (await conToken(t)).estado(otro, 'aprobada');
  await esperar();
  expect((await correoDe(otro)).correo_enviado_at).not.toBeNull();
  expect(notificar).toHaveBeenCalledTimes(3);
});

test('girar una foto la reemplaza, cambia sus medidas, vuelve al encuadre automático y la pantalla ve otra versión', async () => {
  const sharp = require('sharp');
  await registrar();
  const t = await token();
  const [{ id }] = (await (await conToken(t)).get('/panel/registros')).body.data.registros;
  await (await conToken(t)).encuadre(id, { zoom: 2, x: 50, y: 50 });
  await (await conToken(t)).estado(id, 'aprobada');
  const antes = (await pantalla())[0];
  const [archivoAntes] = fs.readdirSync(dir);

  const r = await (await cliente()).put(`${API}/panel/registros/${id}/girar`).set('Authorization', `Bearer ${t}`).send({ grados: 90 });
  expect(r.body).toEqual({ success: true, data: { id, foto_ancho: 1200, foto_alto: 900, encuadre: null } });

  const despues = (await pantalla())[0];
  expect(despues).toMatchObject({ ancho: 1200, alto: 900, encuadre: null });
  expect(despues.version).not.toBe(antes.version);
  const archivos = fs.readdirSync(dir);
  expect(archivos).toHaveLength(1);
  expect(archivos[0]).not.toBe(archivoAntes);
  expect(await sharp(path.join(dir, archivos[0])).metadata()).toMatchObject({ width: 1200, height: 900 });

  const mal = await (await cliente()).put(`${API}/panel/registros/${id}/girar`).set('Authorization', `Bearer ${t}`).send({ grados: 45 });
  expect(mal.status).toBe(422);
  expect((await (await cliente()).put(`${API}/panel/registros/999999/girar`).set('Authorization', `Bearer ${t}`).send({ grados: 90 })).status).toBe(404);
});
