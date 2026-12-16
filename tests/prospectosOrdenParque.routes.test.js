/**
 * GET /prospectos/:id/orden-parque (spec 2026-12-16): datos de la orden de
 * parque del ERP que el asesor anotó en el cliente. Mismo alcance que la ficha,
 * con el svAreaGuard real. Servicios simulados: no toca la base ni el ERP.
 */
jest.mock('../src/utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
jest.mock('../src/sv/services/prospectos.service');
jest.mock('../src/sv/services/datosServicio', () => ({ armar: jest.fn(), deContrato: jest.fn() }));
jest.mock('../src/sv/services/ordenParque', () => ({ deNumero: jest.fn() }));

const express = require('express');
const request = require('supertest');
const logger = require('../src/utils/logger');
const prospectos = require('../src/sv/services/prospectos.service');
const ordenParque = require('../src/sv/services/ordenParque');
const { svAreaGuard } = require('../src/sv/middleware/svAreaGuard');
const { capturarAsync } = require('../src/sv/utils/capturarAsync');
const { svErrorHandler } = require('../src/sv/middleware/svErrorHandler');
const { escuchar, cerrarTodos } = require('./helpers/servidorLocal');

const ASESOR     = { usr_id: 10, usr_area_id: 1, usr_grupo_id: 1, rol: { rol_codigo: 'ASESOR', rol_nivel: 4 } };
const SUPERVISOR = { usr_id: 20, usr_area_id: 1, usr_grupo_id: 1, gruposExtra: [], rol: { rol_codigo: 'SUPERVISOR', rol_nivel: 3 } };

// 100 a 103: del asesor 10, grupo 1. 200: de otro asesor, en el grupo 2 de la misma área.
const FILA = (id, numero, extra = {}) => ({ prosp_id: id, prosp_asesor_id: 10, prosp_grupo_id: 1, prosp_area_id: 1, prosp_orden_parque: numero, ...extra });
const FILAS = {
  100: FILA(100, '024132'),
  101: FILA(101, null),
  102: FILA(102, ' 024132 '),
  103: FILA(103, '024 132'),
  200: FILA(200, '024132', { prosp_asesor_id: 30, prosp_grupo_id: 2 })
};
const DATOS = {
  encontrada: true, erp_error: null,
  orden: {
    fecha: '2026-12-14', sede: 'PARQUE CEMENTERIO', tipo_servicio: null, entidad: null, convenio: null,
    titular: { nombre: 'MARTA GOMEZ RUIZ', telefono: '3001234567' }, ser_querido: null, destino_final: 'Inhumación',
    ubicacion: 'B-12', contrato: null, propietario: null, vendedor: null
  },
  lotes: [{ vinculo: 'orden', ubicacion: 'B-12', acomodacion: null, fecha: '2026-12-15', servicio: null, inicia: null, termina: null, propietario: null, contrato: null }],
  exhumaciones: [], cremaciones: [],
  responsables: [{ nombre: 'LUIS GOMEZ', telefono: '3109876543', parentesco: 'HIJO', email: null }]
};
const SIN_ORDEN = { numero: null, encontrada: null, erp_error: null, orden: null, lotes: [], exhumaciones: [], cremaciones: [], responsables: [] };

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
const get = async (user, id) => request(await app(user)).get(`/api/sv/prospectos/${id}/orden-parque`);

beforeEach(() => {
  jest.resetAllMocks();
  prospectos.obtenerOrdenParque.mockImplementation(async (id) => FILAS[id] || null);
  ordenParque.deNumero.mockResolvedValue(DATOS);
});
afterEach(cerrarTodos);

describe('GET /prospectos/:id/orden-parque', () => {
  test('asesor con su cliente y número de orden de parque → 200 con los datos de la orden', async () => {
    const r = await get(ASESOR, 100);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ success: true, data: { numero: '024132', ...DATOS } });
    expect(prospectos.obtenerOrdenParque).toHaveBeenCalledWith(100);
    expect(ordenParque.deNumero).toHaveBeenCalledWith('024132');
    expect(logger.info).toHaveBeenCalledWith('[PROSPECTO_ORDEN_PARQUE] prosp_id=100 usr_id=10 encontrada=true');
  });

  test('el rastro no lleva número de orden, nombres ni teléfonos', async () => {
    await get(ASESOR, 100);
    expect(JSON.stringify(logger.info.mock.calls)).not.toMatch(/024132|MARTA|3001234567|LUIS|3109876543/);
  });

  test('si el ERP falla (encontrada null) responde el aviso y el rastro lo dice', async () => {
    const FALLA = { encontrada: null, erp_error: 'No se pudieron leer los datos del ERP.', orden: null, lotes: [], exhumaciones: [], cremaciones: [], responsables: [] };
    ordenParque.deNumero.mockResolvedValue(FALLA);
    const r = await get(ASESOR, 100);
    expect(r.body).toEqual({ success: true, data: { numero: '024132', ...FALLA } });
    expect(logger.info).toHaveBeenCalledWith('[PROSPECTO_ORDEN_PARQUE] prosp_id=100 usr_id=10 encontrada=null');
  });

  test('sin número de orden de parque → 200 con todo vacío y sin consultar el ERP', async () => {
    const r = await get(ASESOR, 101);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ success: true, data: SIN_ORDEN });
    expect(ordenParque.deNumero).not.toHaveBeenCalled();
  });

  test('un número guardado con espacios por dentro no se consulta', async () => {
    const r = await get(ASESOR, 103);
    expect(r.body).toEqual({ success: true, data: SIN_ORDEN });
    expect(ordenParque.deNumero).not.toHaveBeenCalled();
  });

  test('el número guardado con espacios alrededor se consulta limpio y con el cero', async () => {
    const r = await get(ASESOR, 102);
    expect(r.body.data.numero).toBe('024132');
    expect(ordenParque.deNumero).toHaveBeenCalledWith('024132');
  });

  test.each([['sin número', 101], ['número inválido', 103], ['fuera de alcance', 200], ['no existe', 999]])('sin rastro cuando no se lee la orden: %s', async (_n, id) => {
    await get(ASESOR, id);
    expect(logger.info).not.toHaveBeenCalledWith(expect.stringContaining('[PROSPECTO_ORDEN_PARQUE]'));
  });

  test('asesor con un cliente ajeno → 403 sin consultar', async () => {
    const r = await get(ASESOR, 200);
    expect(r.status).toBe(403);
    expect(r.body.error).toBe('FORBIDDEN');
    expect(ordenParque.deNumero).not.toHaveBeenCalled();
  });

  test('supervisor con un cliente de otro grupo → 403', async () => {
    const r = await get(SUPERVISOR, 200);
    expect(r.status).toBe(403);
    expect(ordenParque.deNumero).not.toHaveBeenCalled();
  });

  test('cliente que no existe → 404', async () => {
    const r = await get(ASESOR, 999);
    expect(r.status).toBe(404);
    expect(r.body).toEqual({ success: false, error: 'NOT_FOUND', message: 'Prospecto no encontrado' });
  });

  test.each([['abc'], ['1e3'], ['0']])('id %p → 404 sin consultar', async (id) => {
    const r = await get(ASESOR, id);
    expect(r.status).toBe(404);
    expect(prospectos.obtenerOrdenParque).not.toHaveBeenCalled();
  });

  test('un error inesperado → 500', async () => {
    ordenParque.deNumero.mockRejectedValue(new Error('db caída'));
    const r = await get(ASESOR, 100);
    expect(r.status).toBe(500);
  });
});
