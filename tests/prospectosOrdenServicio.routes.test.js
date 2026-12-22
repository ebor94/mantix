/**
 * GET /prospectos/:id/orden-servicio (spec 2026-12-01): datos de la orden del
 * ERP que el asesor anotó en el prospecto. Mismo alcance que la ficha, con el
 * svAreaGuard real. Servicios simulados: no toca la base ni el ERP.
 */
jest.mock('../src/utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
jest.mock('../src/sv/services/prospectos.service');
jest.mock('../src/sv/services/datosServicio', () => ({ armar: jest.fn(), deContrato: jest.fn() }));

const express = require('express');
const request = require('supertest');
const logger = require('../src/utils/logger');
const prospectos = require('../src/sv/services/prospectos.service');
const datosServicio = require('../src/sv/services/datosServicio');
const { svAreaGuard } = require('../src/sv/middleware/svAreaGuard');
const { capturarAsync } = require('../src/sv/utils/capturarAsync');
const { svErrorHandler } = require('../src/sv/middleware/svErrorHandler');
const { escuchar, cerrarTodos } = require('./helpers/servidorLocal');

const ASESOR     = { usr_id: 10, usr_area_id: 1, usr_grupo_id: 1, rol: { rol_codigo: 'ASESOR', rol_nivel: 4 } };
const SUPERVISOR = { usr_id: 20, usr_area_id: 1, usr_grupo_id: 1, gruposExtra: [], rol: { rol_codigo: 'SUPERVISOR', rol_nivel: 3 } };

// 100 a 102: del asesor 10, grupo 1. 200: de otro asesor, en el grupo 2 de la misma área.
const FILAS = {
  100: { prosp_id: 100, prosp_asesor_id: 10, prosp_grupo_id: 1, prosp_area_id: 1, prosp_orden_servicio: '42662' },
  101: { prosp_id: 101, prosp_asesor_id: 10, prosp_grupo_id: 1, prosp_area_id: 1, prosp_orden_servicio: null },
  102: { prosp_id: 102, prosp_asesor_id: 10, prosp_grupo_id: 1, prosp_area_id: 1, prosp_orden_servicio: ' 42662 ' },
  200: { prosp_id: 200, prosp_asesor_id: 30, prosp_grupo_id: 2, prosp_area_id: 1, prosp_orden_servicio: '42662' }
};
const DATOS = {
  erp_error: null, encontrada: true,
  servicio: { tipo_servicio: 'Completos', convenio: 'Planes Integral', destino_final: null, observaciones: null, exequias: [] },
  ser_querido: 'PEREZ GOMEZ LUIS',
  contratante: { nombre: 'MARTA GOMEZ RUIZ', telefono: '3001234567' },
  solicitante: { nombre: 'ANA RUIZ', telefono: '3001112233' }
};
const SIN_ORDEN = { contrato: null, encontrada: null, erp_error: null, servicio: null, ser_querido: null, contratante: null, solicitante: null };

function app(user) {
  const router = express.Router();
  router.use('/prospectos', require('../src/sv/routes/prospectos.routes'));
  capturarAsync(router);
  router.use(svErrorHandler);
  const a = express();
  a.use(express.json());
  a.use((req, res, next) => { req.user = user; next(); });
  a.use(svAreaGuard);
  a.use('/api/sv', router);
  return escuchar(a);
}
const get = async (user, id) => request(await app(user)).get(`/api/sv/prospectos/${id}/orden-servicio`);

beforeEach(() => {
  jest.resetAllMocks();
  prospectos.obtenerOrdenServicio.mockImplementation(async (id) => FILAS[id] || null);
  datosServicio.deContrato.mockResolvedValue(DATOS);
});
afterEach(cerrarTodos);

describe('GET /prospectos/:id/orden-servicio', () => {
  test('asesor con su prospecto y número de orden → 200 con los datos de la orden', async () => {
    const r = await get(ASESOR, 100);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ success: true, data: { contrato: '42662', ...DATOS } });
    expect(prospectos.obtenerOrdenServicio).toHaveBeenCalledWith(100);
    expect(datosServicio.deContrato).toHaveBeenCalledWith('42662');
    expect(logger.info).toHaveBeenCalledWith('[PROSPECTO_ORDEN] prosp_id=100 usr_id=10 encontrada=true');
  });

  test('el rastro no lleva número de contrato, nombre ni teléfono', async () => {
    await get(ASESOR, 100);
    expect(JSON.stringify(logger.info.mock.calls)).not.toMatch(/42662|MARTA|3001234567|PEREZ|ANA RUIZ|3001112233/);
  });

  test('si el ERP falla (encontrada null) el rastro lo dice', async () => {
    datosServicio.deContrato.mockResolvedValue({ ...DATOS, encontrada: null, erp_error: 'ERP no disponible', servicio: null, contratante: null });
    await get(ASESOR, 100);
    expect(logger.info).toHaveBeenCalledWith('[PROSPECTO_ORDEN] prosp_id=100 usr_id=10 encontrada=null');
  });

  test.each([['sin número', 101], ['fuera de alcance', 200], ['no existe', 999]])('sin rastro cuando no se lee la orden: %s', async (_n, id) => {
    await get(ASESOR, id);
    expect(logger.info).not.toHaveBeenCalledWith(expect.stringContaining('[PROSPECTO_ORDEN]'));
  });

  test('sin número de orden → 200 con todo en null y sin consultar H360 ni el ERP', async () => {
    const r = await get(ASESOR, 101);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ success: true, data: SIN_ORDEN });
    expect(datosServicio.deContrato).not.toHaveBeenCalled();
  });

  test('el número guardado con espacios alrededor se consulta limpio', async () => {
    const r = await get(ASESOR, 102);
    expect(r.body.data.contrato).toBe('42662');
    expect(datosServicio.deContrato).toHaveBeenCalledWith('42662');
  });

  test('asesor con un prospecto ajeno → 403 sin consultar', async () => {
    const r = await get(ASESOR, 200);
    expect(r.status).toBe(403);
    expect(r.body.error).toBe('FORBIDDEN');
    expect(datosServicio.deContrato).not.toHaveBeenCalled();
  });

  test('supervisor con un prospecto de otro grupo → 403', async () => {
    const r = await get(SUPERVISOR, 200);
    expect(r.status).toBe(403);
    expect(datosServicio.deContrato).not.toHaveBeenCalled();
  });

  test('prospecto que no existe → 404', async () => {
    const r = await get(ASESOR, 999);
    expect(r.status).toBe(404);
    expect(r.body).toEqual({ success: false, error: 'NOT_FOUND', message: 'Prospecto no encontrado' });
  });

  test.each([['abc'], ['1e3'], ['0']])('id %p → 404 sin consultar', async (id) => {
    const r = await get(ASESOR, id);
    expect(r.status).toBe(404);
    expect(prospectos.obtenerOrdenServicio).not.toHaveBeenCalled();
  });

  test('un error inesperado → 500', async () => {
    datosServicio.deContrato.mockRejectedValue(new Error('db caída'));
    const r = await get(ASESOR, 100);
    expect(r.status).toBe(500);
  });
});
