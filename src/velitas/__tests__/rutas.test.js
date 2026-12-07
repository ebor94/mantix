const fs = require('fs');
const os = require('os');
const path = require('path');
const request = require('supertest');
const { servir, cerrarServidores } = require('../../testing/servidorPrueba');
const { crearAppPrueba, CONFIG, ORIGEN } = require('../testing/appPrueba');
const VelitasError = require('../utils/VelitasError');

jest.mock('../../utils/logger', () => ({ error: jest.fn(), warn: jest.fn(), info: jest.fn() }));
afterEach(cerrarServidores);

const API = '/api/velitas/v1';
const cliente = async (app) => request(await servir(app));
const token = async (app) => (await (await cliente(app)).post(`${API}/panel/login`).set('Origin', ORIGEN)
  .send({ usuario: 'panel', clave: 'clave-de-prueba' })).body.data.token;

describe('público', () => {
  const enviar = async (app, { origen = ORIGEN, campos = {}, foto = Buffer.from('jpg') } = {}) => {
    let p = (await cliente(app)).post(`${API}/registros`);
    if (origen) p = p.set('Origin', origen);
    p = p.field('nombre_completo', 'Ana Pérez');
    for (const [k, v] of Object.entries(campos)) p = p.field(k, v);
    if (foto) p = p.attach('foto', foto, { filename: 'f.jpg', contentType: 'image/jpeg' });
    return p;
  };

  test('GET /estado', async () => {
    const r = await (await cliente(crearAppPrueba().app)).get(`${API}/estado`);
    expect(r.body).toEqual({ success: true, data: { abiertas: true, versionPolitica: 'v-prueba' } });
  });

  test('POST válido entrega cuerpo y foto al servicio', async () => {
    const { app, deps } = crearAppPrueba();
    const r = await enviar(app, { campos: { documento: '1090' } });
    expect(r.status).toBe(201);
    const llamada = deps.servicio.registrar.mock.calls[0][0];
    expect(llamada.cuerpo).toMatchObject({ nombre_completo: 'Ana Pérez', documento: '1090' });
    expect(llamada.archivo.toString()).toBe('jpg');
    // El correo no sale al registrar: espera a que el personal apruebe (y encuadre) la foto.
    expect(deps.correo.enviarRecordatorio).not.toHaveBeenCalled();
  });

  test('origen ajeno: 403', async () => {
    const { app, deps } = crearAppPrueba();
    expect((await enviar(app, { origen: 'https://otro.com' })).status).toBe(403);
    expect(deps.servicio.registrar).not.toHaveBeenCalled();
  });

  test('honeypot: 201 sin guardar', async () => {
    const { app, deps } = crearAppPrueba();
    expect((await enviar(app, { campos: { sitio_web: 'spam' } })).status).toBe(201);
    expect(deps.servicio.registrar).not.toHaveBeenCalled();
  });

  test('cerrado: 403 CERRADAS antes de recibir la foto', async () => {
    const { app, deps } = crearAppPrueba({}, { config: { ...CONFIG, abiertas: false } });
    const r = await enviar(app);
    expect(r.status).toBe(403);
    expect(r.body.motivo).toBe('CERRADAS');
    expect(deps.servicio.registrar).not.toHaveBeenCalled();
  });

  test('foto de más de 10 MB: 413 en el campo foto', async () => {
    const { app } = crearAppPrueba();
    const r = await enviar(app, { foto: Buffer.alloc(10 * 1024 * 1024 + 1) });
    expect(r.status).toBe(413);
    expect(r.body.errores.foto).toMatch(/10 MB/);
  });

  test('errores del servicio salen con el contrato', async () => {
    const { app, deps } = crearAppPrueba();
    deps.servicio.registrar.mockRejectedValue(new VelitasError(422, 'VALIDACION', 'Revisa', { documento: 'mal' }));
    const r = await enviar(app);
    expect(r.status).toBe(422);
    expect(r.body).toEqual({ success: false, motivo: 'VALIDACION', message: 'Revisa', errores: { documento: 'mal' } });
  });
});

describe('pantalla', () => {
  let dir;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'velitas-')); });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  test('la lista solo trae lo que da el repositorio de aprobadas, sin caché', async () => {
    const { app, deps } = crearAppPrueba();
    deps.repo.aprobadasParaPantalla.mockResolvedValue([{ id: 3, nombre: 'José', ancho: 900, alto: 1200 }]);
    const r = await (await cliente(app)).get(`${API}/pantalla/fotos`);
    expect(r.body.data).toEqual([{ id: 3, nombre: 'José', ancho: 900, alto: 1200 }]);
    expect(r.headers['cache-control']).toBe('no-store');
  });

  test('sirve la foto aprobada y pide al repositorio solo aprobadas', async () => {
    const archivo = path.join(dir, 'f.jpg');
    fs.writeFileSync(archivo, 'JPG');
    const { app, deps } = crearAppPrueba({ fotos: { ruta: jest.fn(() => archivo) } });
    deps.repo.fotoPorId.mockResolvedValue({ id: 3, foto_ruta: 'f.jpg' });
    const r = await (await cliente(app)).get(`${API}/pantalla/fotos/3`);
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toBe('image/jpeg');
    expect(deps.repo.fotoPorId).toHaveBeenCalledWith(3, { soloAprobada: true });
  });

  test('una foto no aprobada (o inexistente) es 404', async () => {
    const { app } = crearAppPrueba();
    expect((await (await cliente(app)).get(`${API}/pantalla/fotos/3`)).status).toBe(404);
    expect((await (await cliente(app)).get(`${API}/pantalla/fotos/abc`)).status).toBe(404);
  });
});

describe('panel', () => {
  test('login incorrecto: 401', async () => {
    const r = await (await cliente(crearAppPrueba().app)).post(`${API}/panel/login`).set('Origin', ORIGEN)
      .send({ usuario: 'panel', clave: 'mala' });
    expect(r.status).toBe(401);
  });

  test('sin token no hay listado ni cambios', async () => {
    const { app, deps } = crearAppPrueba();
    expect((await (await cliente(app)).get(`${API}/panel/registros`)).status).toBe(401);
    expect((await (await cliente(app)).patch(`${API}/panel/registros/1`).send({ estado: 'aprobada' })).status).toBe(401);
    expect(deps.repo.cambiarEstado).not.toHaveBeenCalled();
  });

  test('con token lista y aprueba', async () => {
    const { app, deps } = crearAppPrueba();
    const t = await token(app);
    expect((await (await cliente(app)).get(`${API}/panel/registros`).set('Authorization', `Bearer ${t}`)).status).toBe(200);
    const r = await (await cliente(app)).patch(`${API}/panel/registros/4`).set('Authorization', `Bearer ${t}`).send({ estado: 'aprobada' });
    expect(r.body).toEqual({ success: true, data: { id: 4, estado: 'aprobada' } });
    expect(deps.repo.cambiarEstado).toHaveBeenCalledWith(4, 'aprobada');
    expect(deps.correo.enviarRecordatorio).toHaveBeenCalledWith(4);
  });

  test('rechazar o devolver a pendiente no envía correo', async () => {
    const { app, deps } = crearAppPrueba();
    const t = await token(app);
    for (const estado of ['rechazada', 'pendiente']) {
      await (await cliente(app)).patch(`${API}/panel/registros/4`).set('Authorization', `Bearer ${t}`).send({ estado });
    }
    expect(deps.correo.enviarRecordatorio).not.toHaveBeenCalled();
  });

  test('estado inválido: 422; registro inexistente: 404', async () => {
    const { app, deps } = crearAppPrueba();
    const t = await token(app);
    const auth = (p) => p.set('Authorization', `Bearer ${t}`);
    expect((await auth((await cliente(app)).patch(`${API}/panel/registros/4`)).send({ estado: 'borrada' })).status).toBe(422);
    deps.repo.cambiarEstado.mockResolvedValue(false);
    expect((await auth((await cliente(app)).patch(`${API}/panel/registros/99`)).send({ estado: 'rechazada' })).status).toBe(404);
  });

  test('guarda el encuadre manual o lo vuelve automático', async () => {
    const { app, deps } = crearAppPrueba();
    const t = await token(app);
    const poner = async (cuerpo, id = 4) => (await cliente(app)).put(`${API}/panel/registros/${id}/encuadre`)
      .set('Authorization', `Bearer ${t}`).send(cuerpo);

    const r = await poner({ encuadre: { zoom: 2.345, x: 40, y: 82.5 } });
    expect(r.body).toEqual({ success: true, data: { id: 4, encuadre: { zoom: 2.35, x: 40, y: 82.5 } } });
    expect(deps.repo.guardarEncuadre).toHaveBeenCalledWith(4, { zoom: 2.35, x: 40, y: 82.5 });

    expect((await poner({ encuadre: null })).body.data.encuadre).toBeNull();
    expect(deps.repo.guardarEncuadre).toHaveBeenLastCalledWith(4, null);
  });

  test('encuadre inválido: 422; sin token: 401; inexistente: 404', async () => {
    const { app, deps } = crearAppPrueba();
    const t = await token(app);
    const poner = async (cuerpo, id = 4) => (await cliente(app)).put(`${API}/panel/registros/${id}/encuadre`)
      .set('Authorization', `Bearer ${t}`).send(cuerpo);
    for (const encuadre of [{ zoom: 0.2, x: 50, y: 50 }, { zoom: 2, x: 120, y: 50 }, { zoom: '2', x: 50, y: 50 }, {}, 'x']) {
      expect((await poner({ encuadre })).status).toBe(422);
    }
    expect((await poner({})).status).toBe(422);
    expect((await (await cliente(app)).put(`${API}/panel/registros/4/encuadre`).send({ encuadre: null })).status).toBe(401);
    expect(deps.repo.guardarEncuadre).not.toHaveBeenCalled();
    deps.repo.guardarEncuadre.mockResolvedValue(false);
    expect((await poner({ encuadre: null }, 99)).status).toBe(404);
  });

  test('el panel ve fotos en cualquier estado', async () => {
    const { app, deps } = crearAppPrueba();
    const t = await token(app);
    await (await cliente(app)).get(`${API}/panel/fotos/5`).set('Authorization', `Bearer ${t}`);
    expect(deps.repo.fotoPorId).toHaveBeenCalledWith(5);
  });
});

describe('recuerdos (imagen del correo)', () => {
  const TOKEN = 'b'.repeat(32);

  test('dibuja la foto del token con el encuadre vigente', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'velitas-rec-'));
    const archivo = path.join(dir, 'f.jpg');
    fs.writeFileSync(archivo, 'jpg');
    const encuadre = { zoom: 2, x: 50, y: 70 };
    const { app, deps } = crearAppPrueba({
      fotos: { ruta: jest.fn(() => archivo) },
    });
    deps.repo.recuerdoPorToken.mockResolvedValue({ foto_ruta: 'f.jpg', ancho: 900, alto: 1200, nombre: 'José', encuadre });
    const r = await (await cliente(app)).get(`${API}/recuerdos/${TOKEN}.jpg`);
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toBe('image/jpeg');
    expect(r.body.toString()).toBe('recuerdo');
    expect(deps.repo.recuerdoPorToken).toHaveBeenCalledWith(TOKEN);
    expect(deps.componer).toHaveBeenCalledWith({ jpg: Buffer.from('jpg'), ancho: 900, alto: 1200, nombre: 'José', encuadre });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('token desconocido o mal formado: 404 sin consultar de más', async () => {
    const { app, deps } = crearAppPrueba();
    expect((await (await cliente(app)).get(`${API}/recuerdos/${TOKEN}.jpg`)).status).toBe(404);
    expect((await (await cliente(app)).get(`${API}/recuerdos/123.jpg`)).status).toBe(404);
    expect(deps.repo.recuerdoPorToken).toHaveBeenCalledTimes(1);
  });
});

describe('girar foto', () => {
  test('exige sesión y un giro válido', async () => {
    const { app, deps } = crearAppPrueba();
    expect((await (await cliente(app)).put(`${API}/panel/registros/4/girar`).send({ grados: 90 })).status).toBe(401);
    const t = await token(app);
    const r = await (await cliente(app)).put(`${API}/panel/registros/4/girar`).set('Authorization', `Bearer ${t}`).send({ grados: '90' });
    expect(r.status).toBe(422);
    expect(deps.repo.reemplazarFoto).not.toHaveBeenCalled();
  });
});
