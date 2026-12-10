/** Rutas del reporte de salas de velación (spec 2026-12-10). */
jest.mock('../src/utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
jest.mock('../src/sv/models', () => ({ SvUsuario: { findAll: jest.fn() }, SvGrupo: { findByPk: jest.fn() } }));
jest.mock('../src/sv/services/reportesPrenec.service', () => ({
  catalogo: jest.fn(), nuevos: jest.fn(), descartados: jest.fn(), resumenGestiones: jest.fn()
}));
jest.mock('../src/sv/services/reporteSalas.service', () => ({
  ...jest.requireActual('../src/sv/services/reporteSalas.service'),
  filas: jest.fn()
}));
jest.mock('../src/sv/services/reporteSalasExcel.service', () => ({ escribir: jest.fn() }));

const express = require('express');
const request = require('supertest');
const logger = require('../src/utils/logger');
const prenec = require('../src/sv/services/reportesPrenec.service');
const salas = require('../src/sv/services/reporteSalas.service');
const excel = require('../src/sv/services/reporteSalasExcel.service');
const { svAreaGuard } = require('../src/sv/middleware/svAreaGuard');
const { capturarAsync } = require('../src/sv/utils/capturarAsync');
const { svErrorHandler } = require('../src/sv/middleware/svErrorHandler');
const { escuchar, cerrarTodos } = require('./helpers/servidorLocal');

// Prenecesidad es el área 1 (grupos 1 y 11); Empresariales, la 2.
const CAT = { areaId: 1, descartadosIds: [6] };
const usuario = (rol_codigo, extra = {}) => ({
  usr_id: 7, usr_area_id: 1, usr_grupo_id: 1, rol: { rol_codigo }, gruposExtra: [], areasExtra: [], ...extra
});
const ASESOR     = usuario('ASESOR');
const SUPERVISOR = usuario('SUPERVISOR', { gruposExtra: [{ grupo_id: 11 }] });
const ADMIN      = usuario('ADMIN_AREA');
const ADMIN_OTRA = usuario('ADMIN_AREA', { usr_area_id: 2, usr_grupo_id: 2 });

async function cliente(user) {
  const r = express.Router();
  r.use('/reportes', svAreaGuard, require('../src/sv/routes/reportes.routes'));
  capturarAsync(r);
  r.use(svErrorHandler);
  const a = express();
  a.use(express.json());
  a.use((req, res, next) => { req.user = user; next(); });
  a.use('/api/sv', r);
  return request(await escuchar(a));
}
// El Excel llega como bytes; los errores, como JSON dentro de esos bytes.
const binario = (res, cb) => {
  const partes = [];
  res.on('data', (c) => partes.push(c));
  res.on('end', () => cb(null, Buffer.concat(partes)));
};
const json = (r) => JSON.parse(r.body.toString());
const RANGO = 'desde=2026-12-01&hasta=2026-12-10';
const pedirSalas = async (user, query = RANGO) => (await cliente(user)).get(`/api/sv/reportes/prenec/salas?${query}`);
const pedirExcel = async (user, body) => (await cliente(user))
  .post('/api/sv/reportes/prenec/salas/excel').send(body).buffer(true).parse(binario);

const FILAS = [{ homenaje_sala_id: 1 }, { homenaje_sala_id: 2 }, { homenaje_sala_id: 3 }];
const BODY = { desde: '2026-12-01', hasta: '2026-12-10', ids: [3, 1] };
const ERP_ERROR = 'No se pudieron leer los datos del ERP.';

beforeEach(() => {
  jest.resetAllMocks();
  prenec.catalogo.mockResolvedValue(CAT);
  salas.filas.mockResolvedValue({ erp_error: null, filas: FILAS });
  excel.escribir.mockResolvedValue(Buffer.from('libro'));
});
afterEach(cerrarTodos);

describe('GET /reportes/prenec/salas', () => {
  test.each([
    ['ASESOR', ASESOR, 'Solo jefes y supervisores ven los reportes'],
    ['ADMIN_AREA de otra área', ADMIN_OTRA, 'Fuera de tu área']
  ])('%s → 403 sin consultar', async (_n, user, mensaje) => {
    const r = await pedirSalas(user);
    expect(r.status).toBe(403);
    expect(r.body).toEqual({ success: false, error: 'FORBIDDEN', message: mensaje });
    expect(salas.filas).not.toHaveBeenCalled();
  });

  test.each([
    ['ADMIN_AREA, toda el área', ADMIN, null],
    ['SUPERVISOR, todos los servicios con sus grupos para Ver gestiones', SUPERVISOR, [1, 11]]
  ])('%s → 200', async (_n, user, grupos) => {
    const r = await pedirSalas(user);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      success: true,
      data: { desde: '2026-12-01', hasta: '2026-12-10', erp_error: null, total: 3, filas: FILAS }
    });
    expect(salas.filas).toHaveBeenCalledWith({ desde: '2026-12-01', hasta: '2026-12-10', grupos });
    expect(logger.info).toHaveBeenCalledWith('[REPORTE_PRENEC] tipo=salas usr_id=7 desde=2026-12-01 hasta=2026-12-10 total=3');
  });

  test('pasa el aviso del ERP', async () => {
    salas.filas.mockResolvedValue({ erp_error: ERP_ERROR, filas: [] });
    const r = await pedirSalas(ADMIN);
    expect(r.body.data).toEqual({ desde: '2026-12-01', hasta: '2026-12-10', erp_error: ERP_ERROR, total: 0, filas: [] });
  });

  test('un rango de 93 días responde 422 y uno de 92 se acepta', async () => {
    const largo = await pedirSalas(ADMIN, 'desde=2026-09-09&hasta=2026-12-10');
    expect(largo.status).toBe(422);
    expect(largo.body).toEqual({ success: false, error: 'VALIDATION_ERROR', message: 'En Salas de velación el rango no puede pasar de 92 días' });
    expect(salas.filas).not.toHaveBeenCalled();
    expect((await pedirSalas(ADMIN, 'desde=2026-09-10&hasta=2026-12-10')).status).toBe(200);
  });

  test('Desde mayor que Hasta responde 422', async () => {
    const r = await pedirSalas(ADMIN, 'desde=2026-12-10&hasta=2026-12-09');
    expect(r.status).toBe(422);
    expect(r.body.message).toBe('La fecha Desde no puede ser mayor que Hasta');
  });

  test('con más de 2000 servicios responde 422', async () => {
    salas.filas.mockResolvedValue({ demasiados: true });
    const r = await pedirSalas(ADMIN);
    expect(r.status).toBe(422);
    expect(r.body).toEqual({ success: false, error: 'VALIDATION_ERROR', message: 'Hay más de 2000 servicios en el rango; acórtalo' });
  });
});

describe('POST /reportes/prenec/salas/excel', () => {
  test('escribe las filas de los ids, en ese orden, y las descarga', async () => {
    salas.filas.mockResolvedValue({ erp_error: ERP_ERROR, filas: FILAS });
    const r = await pedirExcel(ADMIN, { ...BODY, ids: [3, 99, 1] });
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    expect(r.headers['content-disposition']).toBe('attachment; filename="salas-velacion-2026-12-01-a-2026-12-10.xlsx"');
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.body.toString()).toBe('libro');
    expect(salas.filas).toHaveBeenCalledWith({ desde: '2026-12-01', hasta: '2026-12-10', grupos: null });
    expect(excel.escribir).toHaveBeenCalledWith({
      desde: '2026-12-01', hasta: '2026-12-10', erpError: ERP_ERROR,
      filas: [{ homenaje_sala_id: 3 }, { homenaje_sala_id: 1 }]
    });
    expect(logger.info).toHaveBeenCalledWith('[REPORTE_PRENEC] tipo=salas_excel usr_id=7 desde=2026-12-01 hasta=2026-12-10 total=2');
  });

  test.each([
    ['ids vacío', { ...BODY, ids: [] }],
    ['más de 2000 ids', { ...BODY, ids: Array.from({ length: 2001 }, (_, i) => i + 1) }],
    ['un id que no es entero', { ...BODY, ids: ['x'] }],
    ['ids repetidos', { ...BODY, ids: [1, 1] }],
    ['sin ids', { desde: BODY.desde, hasta: BODY.hasta }],
    ['sin desde', { hasta: BODY.hasta, ids: [1] }]
  ])('%s → 422 sin consultar', async (_n, body) => {
    const r = await pedirExcel(ADMIN, body);
    expect(r.status).toBe(422);
    expect(json(r).error).toBe('VALIDATION_ERROR');
    expect(salas.filas).not.toHaveBeenCalled();
  });

  test('ASESOR → 403', async () => {
    const r = await pedirExcel(ASESOR, BODY);
    expect(r.status).toBe(403);
    expect(json(r).message).toBe('Solo jefes y supervisores ven los reportes');
  });

  test('un rango de 93 días responde 422', async () => {
    const r = await pedirExcel(ADMIN, { ...BODY, desde: '2026-09-09' });
    expect(r.status).toBe(422);
    expect(json(r).message).toBe('En Salas de velación el rango no puede pasar de 92 días');
  });

  test('con más de 2000 servicios responde 422 sin escribir el libro', async () => {
    salas.filas.mockResolvedValue({ demasiados: true });
    const r = await pedirExcel(ADMIN, BODY);
    expect(r.status).toBe(422);
    expect(json(r).message).toBe('Hay más de 2000 servicios en el rango; acórtalo');
    expect(excel.escribir).not.toHaveBeenCalled();
  });
});
