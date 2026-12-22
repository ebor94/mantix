/** Rutas del reporte de ventas de Prenecesidad (spec 2026-12-11). */
jest.mock('../src/utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
jest.mock('../src/sv/models', () => ({ SvUsuario: { findAll: jest.fn() }, SvGrupo: { findByPk: jest.fn() } }));
jest.mock('../src/sv/services/reportesPrenec.service', () => ({
  catalogo: jest.fn(), nuevos: jest.fn(), descartados: jest.fn(), resumenGestiones: jest.fn()
}));
jest.mock('../src/sv/services/reporteVentas.service', () => ({
  ...jest.requireActual('../src/sv/services/reporteVentas.service'),
  ventas: jest.fn()
}));
jest.mock('../src/sv/services/reporteVentasExcel.service', () => ({ escribir: jest.fn() }));

const express = require('express');
const request = require('supertest');
const logger = require('../src/utils/logger');
const prenec = require('../src/sv/services/reportesPrenec.service');
const svc = require('../src/sv/services/reporteVentas.service');
const excel = require('../src/sv/services/reporteVentasExcel.service');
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
const RANGO = 'desde=2026-12-01&hasta=2026-12-11';
const pedirVentas = async (user, query = RANGO) => (await cliente(user)).get(`/api/sv/reportes/prenec/ventas?${query}`);
const pedirExcel = async (user, body) => (await cliente(user))
  .post('/api/sv/reportes/prenec/ventas/excel').send(body).buffer(true).parse(binario);

const ITEM = (prod_id, categoria, valor, suma_meta = true) => ({ prod_id, producto: `P${prod_id}`, categoria, cantidad: 1, valor, suma_meta });
const VENTA = (id, items) => ({ venta_id: id, fecha: '2026-12-03', items });
const VENTAS = [
  VENTA(1, [ITEM(5, 'Lotes', 1000000), ITEM(9, 'CYM', 200000, false)]),
  VENTA(2, [ITEM(5, 'Lotes', 2400000)]),
  VENTA(3, [ITEM(11, null, 500000)])
];
const BODY = { desde: '2026-12-01', hasta: '2026-12-11', ids: [3, 1] };

beforeEach(() => {
  jest.resetAllMocks();
  prenec.catalogo.mockResolvedValue(CAT);
  svc.ventas.mockResolvedValue({ ventas: VENTAS });
  excel.escribir.mockResolvedValue(Buffer.from('libro'));
});
afterEach(cerrarTodos);

describe('GET /reportes/prenec/ventas', () => {
  test.each([
    ['ADMIN_AREA de otra área', ADMIN_OTRA, 'Fuera de tu área'],
    // Ni jefe ni asesor: sin asesorId en la sesión, sigue sin entrar (spec 2026-12-22).
    ['un rol que no es jefe ni asesor', usuario('OTRO'), 'Solo jefes y supervisores ven los reportes'],
    // AGENTE_SVC trae asesorId, pero sin Prenecesidad no pasa la revisión del área.
    ['AGENTE_SVC de otra área', usuario('AGENTE_SVC', { usr_area_id: 2, usr_grupo_id: 2 }), 'Fuera de tu área']
  ])('%s → 403 sin consultar', async (_n, user, mensaje) => {
    const r = await pedirVentas(user);
    expect(r.status).toBe(403);
    expect(r.body).toEqual({ success: false, error: 'FORBIDDEN', message: mensaje });
    expect(svc.ventas).not.toHaveBeenCalled();
  });

  test.each([
    ['ADMIN_AREA, toda el área', ADMIN, null],
    ['SUPERVISOR, solo sus grupos', SUPERVISOR, [1, 11]]
  ])('%s → 200', async (_n, user, grupos) => {
    const r = await pedirVentas(user);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ success: true, data: { desde: '2026-12-01', hasta: '2026-12-11', total: 3, ventas: VENTAS } });
    expect(svc.ventas).toHaveBeenCalledWith(CAT, { grupos, desde: '2026-12-01', hasta: '2026-12-11', asesorId: null });
    expect(logger.info).toHaveBeenCalledWith('[REPORTE_PRENEC] tipo=ventas usr_id=7 desde=2026-12-01 hasta=2026-12-11 total=3');
  });

  test('un rango de 367 días responde 422 y uno de 366 se acepta', async () => {
    const largo = await pedirVentas(ADMIN, 'desde=2025-12-10&hasta=2026-12-11');
    expect(largo.status).toBe(422);
    expect(largo.body).toEqual({ success: false, error: 'VALIDATION_ERROR', message: 'El rango no puede pasar de 366 días' });
    expect(svc.ventas).not.toHaveBeenCalled();
    expect((await pedirVentas(ADMIN, 'desde=2025-12-11&hasta=2026-12-11')).status).toBe(200);
  });

  test('Desde mayor que Hasta responde 422', async () => {
    const r = await pedirVentas(ADMIN, 'desde=2026-12-11&hasta=2026-12-10');
    expect(r.status).toBe(422);
    expect(r.body.message).toBe('La fecha Desde no puede ser mayor que Hasta');
  });

  test('con más de 3000 ventas responde 422', async () => {
    svc.ventas.mockResolvedValue({ demasiados: true });
    const r = await pedirVentas(ADMIN);
    expect(r.status).toBe(422);
    expect(r.body).toEqual({ success: false, error: 'VALIDATION_ERROR', message: 'Hay más de 3000 ventas en el rango; acórtalo' });
  });

  test('ASESOR → 200 solo con sus ventas: su usr_id y sin grupos', async () => {
    const r = await pedirVentas(ASESOR);
    expect(r.status).toBe(200);
    expect(r.body.data.total).toBe(3);
    expect(svc.ventas).toHaveBeenCalledWith(CAT, { grupos: null, desde: '2026-12-01', hasta: '2026-12-11', asesorId: 7 });
    expect(logger.info).toHaveBeenCalledWith('[REPORTE_PRENEC] tipo=ventas usr_id=7 desde=2026-12-01 hasta=2026-12-11 total=3');
  });

  test('un asesor_id en el pedido no cambia el asesor: sale de la sesión', async () => {
    const r = await pedirVentas(ASESOR, `${RANGO}&asesor_id=99`);
    expect(r.status).toBe(200);
    expect(svc.ventas).toHaveBeenCalledWith(CAT, { grupos: null, desde: '2026-12-01', hasta: '2026-12-11', asesorId: 7 });
  });

  test('un ADMIN_AREA que manda asesor_id sigue viendo toda el área', async () => {
    await pedirVentas(ADMIN, `${RANGO}&asesor_id=99`);
    expect(svc.ventas).toHaveBeenCalledWith(CAT, { grupos: null, desde: '2026-12-01', hasta: '2026-12-11', asesorId: null });
  });

  test('un ASESOR de otra área → 403 sin consultar', async () => {
    const r = await pedirVentas(usuario('ASESOR', { usr_area_id: 2, usr_grupo_id: 2 }));
    expect(r.status).toBe(403);
    expect(r.body).toEqual({ success: false, error: 'FORBIDDEN', message: 'Fuera de tu área' });
    expect(svc.ventas).not.toHaveBeenCalled();
  });
});

describe('POST /reportes/prenec/ventas/excel', () => {
  test('escribe las ventas de los ids en ese orden, con el filtro de productos, y las descarga', async () => {
    const r = await pedirExcel(ADMIN, {
      ...BODY, ids: [3, 99, 1, 2], agrupar_por: 'canal', orden_resumen: { columna: 'nombre', sentido: 'asc' },
      productos: { categoria: 'Lotes', prod_id: null }, filtros_texto: ['Categoría: Lotes']
    });
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    expect(r.headers['content-disposition']).toBe('attachment; filename="ventas-prenec-2026-12-01-a-2026-12-11.xlsx"');
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.body.toString()).toBe('libro');
    expect(svc.ventas).toHaveBeenCalledWith(CAT, { grupos: null, desde: '2026-12-01', hasta: '2026-12-11', asesorId: null });
    expect(excel.escribir).toHaveBeenCalledWith({
      desde: '2026-12-01', hasta: '2026-12-11',
      ventas: [VENTA(1, [ITEM(5, 'Lotes', 1000000)]), VENTA(2, [ITEM(5, 'Lotes', 2400000)])],
      agruparPor: 'canal', orden: { columna: 'nombre', sentido: 'asc' }, filtrosTexto: ['Categoría: Lotes']
    });
    expect(logger.info).toHaveBeenCalledWith('[REPORTE_PRENEC] tipo=ventas_excel usr_id=7 desde=2026-12-01 hasta=2026-12-11 total=2');
  });

  test('sin agrupación, orden, productos ni textos usa los de por omisión', async () => {
    await pedirExcel(ADMIN, BODY);
    expect(excel.escribir).toHaveBeenCalledWith({
      desde: '2026-12-01', hasta: '2026-12-11', ventas: [VENTAS[2], VENTAS[0]],
      agruparPor: 'fuente', orden: { columna: 'total', sentido: 'desc' }, filtrosTexto: []
    });
  });

  test('Sin categoría deja los productos sin categoría', async () => {
    await pedirExcel(ADMIN, { ...BODY, ids: [1, 2, 3], productos: { categoria: 'sin_dato', prod_id: null } });
    expect(excel.escribir.mock.calls[0][0].ventas).toEqual([VENTAS[2]]);
  });

  test('el SUPERVISOR descarga solo con sus grupos', async () => {
    await pedirExcel(SUPERVISOR, BODY);
    expect(svc.ventas).toHaveBeenCalledWith(CAT, { grupos: [1, 11], desde: '2026-12-01', hasta: '2026-12-11', asesorId: null });
  });

  test('si no queda ninguna venta responde 422 sin escribir el libro', async () => {
    const r = await pedirExcel(ADMIN, { ...BODY, ids: [99], productos: { categoria: null, prod_id: 77 } });
    expect(r.status).toBe(422);
    expect(json(r)).toEqual({ success: false, error: 'VALIDATION_ERROR', message: 'No hay ventas para descargar' });
    expect(excel.escribir).not.toHaveBeenCalled();
  });

  test.each([
    ['ids vacío', { ...BODY, ids: [] }],
    ['más de 3000 ids', { ...BODY, ids: Array.from({ length: 3001 }, (_, i) => i + 1) }],
    ['un id que no es entero', { ...BODY, ids: ['x'] }],
    ['ids repetidos', { ...BODY, ids: [1, 1] }],
    ['sin ids', { desde: BODY.desde, hasta: BODY.hasta }],
    ['sin desde', { hasta: BODY.hasta, ids: [1] }],
    ['agrupación desconocida', { ...BODY, agrupar_por: 'sede' }],
    ['columna desconocida', { ...BODY, orden_resumen: { columna: 'porcentaje', sentido: 'asc' } }],
    ['sentido desconocido', { ...BODY, orden_resumen: { columna: 'total', sentido: 'arriba' } }],
    ['categoría vacía', { ...BODY, productos: { categoria: '', prod_id: null } }],
    ['producto que no es entero', { ...BODY, productos: { categoria: null, prod_id: 'x' } }],
    ['más de 10 textos', { ...BODY, filtros_texto: Array.from({ length: 11 }, (_, i) => `F${i}`) }],
    ['un texto de más de 120 caracteres', { ...BODY, filtros_texto: ['x'.repeat(121)] }]
  ])('%s → 422 sin consultar', async (_n, body) => {
    const r = await pedirExcel(ADMIN, body);
    expect(r.status).toBe(422);
    expect(json(r).error).toBe('VALIDATION_ERROR');
    expect(svc.ventas).not.toHaveBeenCalled();
  });

  test('3000 ids se aceptan (el mismo tope del servicio)', async () => {
    expect(svc.TOPE_VENTAS).toBe(3000);
    const r = await pedirExcel(ADMIN, { ...BODY, ids: Array.from({ length: 3000 }, (_, i) => i + 1) });
    expect(r.status).toBe(200);
  });

  test('el ASESOR descarga solo sus ventas', async () => {
    const r = await pedirExcel(ASESOR, BODY);
    expect(r.status).toBe(200);
    expect(svc.ventas).toHaveBeenCalledWith(CAT, { grupos: null, desde: '2026-12-01', hasta: '2026-12-11', asesorId: 7 });
    expect(excel.escribir.mock.calls[0][0].ventas).toEqual([VENTAS[2], VENTAS[0]]);
  });

  test('un rol que no es jefe ni asesor → 403 sin consultar', async () => {
    const r = await pedirExcel(usuario('OTRO'), BODY);
    expect(r.status).toBe(403);
    expect(json(r).message).toBe('Solo jefes y supervisores ven los reportes');
    expect(svc.ventas).not.toHaveBeenCalled();
  });

  test('un rango de 367 días responde 422', async () => {
    const r = await pedirExcel(ADMIN, { ...BODY, desde: '2025-12-10' });
    expect(r.status).toBe(422);
    expect(json(r).message).toBe('El rango no puede pasar de 366 días');
  });

  test('con más de 3000 ventas responde 422 sin escribir el libro', async () => {
    svc.ventas.mockResolvedValue({ demasiados: true });
    const r = await pedirExcel(ADMIN, BODY);
    expect(r.status).toBe(422);
    expect(json(r).message).toBe('Hay más de 3000 ventas en el rango; acórtalo');
    expect(excel.escribir).not.toHaveBeenCalled();
  });
});
