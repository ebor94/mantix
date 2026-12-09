jest.mock('../src/utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
jest.mock('../src/sv/models', () => ({ SvUsuario: { findAll: jest.fn() }, SvGrupo: { findByPk: jest.fn() } }));
jest.mock('../src/sv/services/reportesPrenec.service', () => ({ catalogo: jest.fn(), nuevos: jest.fn(), descartados: jest.fn() }));

const express = require('express');
const request = require('supertest');
const logger = require('../src/utils/logger');
const svc = require('../src/sv/services/reportesPrenec.service');
const { svAreaGuard } = require('../src/sv/middleware/svAreaGuard');
const { capturarAsync } = require('../src/sv/utils/capturarAsync');
const { svErrorHandler } = require('../src/sv/middleware/svErrorHandler');
const { hoyBogotaISO } = require('../src/sv/utils/fechas');
const { escuchar, cerrarTodos } = require('./helpers/servidorLocal');

// Prenecesidad es el área 1 (grupos 1 y 11); Empresariales, la 2; PAP, la 3.
const CAT = { areaId: 1, descartadosIds: [6] };
const usuario = (rol_codigo, extra = {}) => ({
  usr_id: 7, usr_area_id: 1, usr_grupo_id: 1, rol: { rol_codigo }, gruposExtra: [], areasExtra: [], ...extra
});
const ASESOR     = usuario('ASESOR');
const AGENTE     = usuario('AGENTE_SVC');
const SUPERVISOR = usuario('SUPERVISOR', { gruposExtra: [{ grupo_id: 11 }] });
const ADMIN      = usuario('ADMIN_AREA');
const ADMIN_OTRA = usuario('ADMIN_AREA', { usr_area_id: 2, usr_grupo_id: 2 });
const ADMIN_COM  = usuario('ADMIN_AREA', { usr_area_id: 2, usr_grupo_id: 2, areasExtra: [{ area_id: 1 }] });
const GERENTE    = usuario('GERENTE_GENERAL', { usr_area_id: null, usr_grupo_id: null, areasExtra: [{ area_id: 1 }, { area_id: 2 }] });
const DIRECTOR   = usuario('DIRECTOR_COMERCIAL', { usr_area_id: 2, usr_grupo_id: 2, areasExtra: [{ area_id: 3 }] });
const SUPER      = usuario('SUPER_ADMIN', { usr_area_id: null, usr_grupo_id: null });

async function pedir(user, ruta) {
  const r = express.Router();
  r.use('/reportes', svAreaGuard, require('../src/sv/routes/reportes.routes'));
  capturarAsync(r);
  r.use(svErrorHandler);
  const a = express();
  a.use((req, res, next) => { req.user = user; next(); });
  a.use('/api/sv', r);
  return request(await escuchar(a)).get(`/api/sv/reportes/${ruta}`);
}

const RESP = { total: 3, items: [] };
const RANGO = 'desde=2026-12-01&hasta=2026-12-09';

beforeEach(() => {
  jest.resetAllMocks();
  svc.catalogo.mockResolvedValue(CAT);
  svc.nuevos.mockResolvedValue(RESP);
  svc.descartados.mockResolvedValue(RESP);
});
afterEach(cerrarTodos);

describe.each(['nuevos', 'descartados'])('GET /reportes/prenec/%s', (tipo) => {
  const ruta = (query = RANGO) => `prenec/${tipo}?${query}`;

  test.each([
    ['ASESOR', ASESOR, 'Solo jefes y supervisores ven los reportes'],
    ['AGENTE_SVC', AGENTE, 'Solo jefes y supervisores ven los reportes'],
    ['ADMIN_AREA de otra área', ADMIN_OTRA, 'Fuera de tu área'],
    ['DIRECTOR_COMERCIAL sin Prenecesidad', DIRECTOR, 'Fuera de tu área']
  ])('%s → 403 sin consultar', async (_n, user, mensaje) => {
    const r = await pedir(user, ruta());
    expect(r.status).toBe(403);
    expect(r.body).toEqual({ success: false, error: 'FORBIDDEN', message: mensaje });
    expect(svc[tipo]).not.toHaveBeenCalled();
  });

  test.each([
    ['ADMIN_AREA', ADMIN, null],
    ['ADMIN_AREA con Prenecesidad como área extra', ADMIN_COM, null],
    ['GERENTE_GENERAL', GERENTE, null],
    ['SUPER_ADMIN', SUPER, null],
    ['SUPERVISOR, solo sus grupos', SUPERVISOR, [1, 11]]
  ])('%s → 200 con grupos %j', async (_n, user, grupos) => {
    const r = await pedir(user, ruta());
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ success: true, data: RESP });
    expect(svc[tipo]).toHaveBeenCalledWith(CAT, expect.objectContaining({
      grupos, desde: '2026-12-01', hasta: '2026-12-09', page: 1, limit: 50
    }));
  });

  test('Desde mayor que Hasta responde 422 sin consultar', async () => {
    const r = await pedir(ADMIN, ruta('desde=2026-12-10&hasta=2026-12-09'));
    expect(r.status).toBe(422);
    expect(r.body).toEqual({ success: false, error: 'VALIDATION_ERROR', message: 'La fecha Desde no puede ser mayor que Hasta' });
    expect(svc[tipo]).not.toHaveBeenCalled();
  });

  test('un rango de 367 días responde 422 y uno de 366 se acepta', async () => {
    const largo = await pedir(ADMIN, ruta('desde=2025-12-08&hasta=2026-12-09'));
    expect(largo.status).toBe(422);
    expect(largo.body).toEqual({ success: false, error: 'VALIDATION_ERROR', message: 'El rango no puede pasar de 366 días' });
    expect((await pedir(ADMIN, ruta('desde=2025-12-09&hasta=2026-12-09'))).status).toBe(200);
  });

  test('sin fechas toma hoy en Colombia', async () => {
    const hoy = hoyBogotaISO();
    expect((await pedir(ADMIN, ruta(''))).status).toBe(200);
    expect(svc[tipo]).toHaveBeenCalledWith(CAT, expect.objectContaining({ desde: hoy, hasta: hoy }));
  });

  test('con una sola fecha, la otra toma el mismo día', async () => {
    await pedir(ADMIN, ruta('desde=2026-12-05'));
    expect(svc[tipo]).toHaveBeenLastCalledWith(CAT, expect.objectContaining({ desde: '2026-12-05', hasta: '2026-12-05' }));
    await pedir(ADMIN, ruta('hasta=2026-12-04'));
    expect(svc[tipo]).toHaveBeenLastCalledWith(CAT, expect.objectContaining({ desde: '2026-12-04', hasta: '2026-12-04' }));
  });

  test('page y limit llegan como número; limit 101 responde 422', async () => {
    await pedir(ADMIN, ruta(`${RANGO}&page=2&limit=20`));
    expect(svc[tipo]).toHaveBeenCalledWith(CAT, expect.objectContaining({ page: 2, limit: 20 }));
    const r = await pedir(ADMIN, ruta(`${RANGO}&limit=101`));
    expect(r.status).toBe(422);
    expect(r.body.error).toBe('VALIDATION_ERROR');
  });

  test('asesor_id llega como número', async () => {
    await pedir(ADMIN, ruta(`${RANGO}&asesor_id=8`));
    expect(svc[tipo]).toHaveBeenCalledWith(CAT, expect.objectContaining({ asesorId: 8 }));
  });

  test('deja en el log solo identificadores y el total', async () => {
    await pedir(ADMIN, ruta());
    expect(logger.info).toHaveBeenCalledWith(`[REPORTE_PRENEC] tipo=${tipo} usr_id=7 desde=2026-12-01 hasta=2026-12-09 total=3`);
  });

  test('un error del servicio responde 500 y el siguiente pedido sigue funcionando', async () => {
    svc[tipo].mockRejectedValueOnce(new Error('falló la base'));
    expect((await pedir(ADMIN, ruta())).status).toBe(500);
    expect((await pedir(ADMIN, ruta())).status).toBe(200);
  });

  test('si falta el área en la base responde 500', async () => {
    svc.catalogo.mockRejectedValueOnce(new Error('Falta configurar el área Prenecesidad'));
    expect((await pedir(ADMIN, ruta())).status).toBe(500);
    expect(svc[tipo]).not.toHaveBeenCalled();
  });
});

describe('filtros propios', () => {
  test('nuevos: origen y asesor', async () => {
    await pedir(ADMIN, `prenec/nuevos?${RANGO}&origen=lista&asesor_id=8`);
    expect(svc.nuevos).toHaveBeenCalledWith(CAT, expect.objectContaining({ origen: 'lista', asesorId: 8 }));
  });

  test('nuevos: sin origen es todos y sin asesor es null', async () => {
    await pedir(ADMIN, `prenec/nuevos?${RANGO}`);
    expect(svc.nuevos).toHaveBeenCalledWith(CAT, expect.objectContaining({ origen: 'todos', asesorId: null }));
  });

  test('nuevos: un origen desconocido responde 422', async () => {
    expect((await pedir(ADMIN, `prenec/nuevos?${RANGO}&origen=otro`)).status).toBe(422);
  });

  test.each(['SITUACION_ECONOMICA', 'OTRO', 'SIN_MOTIVO'])('descartados: motivo %s', async (motivo) => {
    await pedir(ADMIN, `prenec/descartados?${RANGO}&motivo=${motivo}`);
    expect(svc.descartados).toHaveBeenCalledWith(CAT, expect.objectContaining({ motivo }));
  });

  test('descartados: sin motivo ni asesor llegan null', async () => {
    await pedir(ADMIN, `prenec/descartados?${RANGO}`);
    expect(svc.descartados).toHaveBeenCalledWith(CAT, expect.objectContaining({ motivo: null, asesorId: null }));
  });

  test('descartados: un motivo desconocido responde 422', async () => {
    expect((await pedir(ADMIN, `prenec/descartados?${RANGO}&motivo=PRECIO`)).status).toBe(422);
  });
});
