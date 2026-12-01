/**
 * PUT /prospectos/:id y PUT /prospectos/:id/productos con la regla única de
 * alcance (utils/alcanceProspecto) y el svAreaGuard real. Servicio simulado.
 */
jest.mock('../src/utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
jest.mock('../src/sv/services/prospectos.service');

const express = require('express');
const request = require('supertest');
const prospectos = require('../src/sv/services/prospectos.service');
const { svAreaGuard } = require('../src/sv/middleware/svAreaGuard');
const { capturarAsync } = require('../src/sv/utils/capturarAsync');
const { svErrorHandler } = require('../src/sv/middleware/svErrorHandler');
const { escuchar, cerrarTodos } = require('./helpers/servidorLocal');

// Área 1, grupo 1. rol_nivel como en sv_org_roles.
const ASESOR     = { usr_id: 10, usr_area_id: 1, usr_grupo_id: 1, rol: { rol_codigo: 'ASESOR', rol_nivel: 4 } };
const SUPERVISOR = { usr_id: 20, usr_area_id: 1, usr_grupo_id: 1, gruposExtra: [], rol: { rol_codigo: 'SUPERVISOR', rol_nivel: 3 } };

// 100: del asesor 10 en el grupo 1. 200: de otro asesor, en el grupo 2 de la misma área.
const ALCANCES = {
  100: { prosp_id: 100, prosp_asesor_id: 10, prosp_grupo_id: 1, prosp_area_id: 1 },
  200: { prosp_id: 200, prosp_asesor_id: 30, prosp_grupo_id: 2, prosp_area_id: 1 }
};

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

beforeEach(() => {
  jest.resetAllMocks();
  prospectos.obtenerAlcance.mockImplementation(async (id) => ALCANCES[id] || null);
  prospectos.actualizar.mockImplementation(async (id) => ({ prosp_id: id }));
  prospectos.actualizarProductos.mockImplementation(async (id) => ({ prosp_id: id }));
});
afterEach(cerrarTodos);

describe('PUT /prospectos/:id', () => {
  const put = async (user, id, body = { prosp_prioridad: 2 }) =>
    request(await app(user)).put(`/api/sv/prospectos/${id}`).send(body);

  test('asesor con su prospecto → 200 y el servicio recibe su usuario', async () => {
    const r = await put(ASESOR, 100);
    expect(r.status).toBe(200);
    expect(prospectos.actualizar).toHaveBeenCalledWith(100, { prosp_prioridad: 2 }, 10);
  });

  test('asesor con un prospecto ajeno → 403 sin escribir', async () => {
    const r = await put(ASESOR, 200);
    expect(r.status).toBe(403);
    expect(prospectos.actualizar).not.toHaveBeenCalled();
  });

  test('supervisor con un prospecto de su grupo → 200', async () => {
    const r = await put(SUPERVISOR, 100);
    expect(r.status).toBe(200);
    expect(prospectos.actualizar).toHaveBeenCalledWith(100, { prosp_prioridad: 2 }, 20);
  });

  test('supervisor con un prospecto de otro grupo → 403 sin escribir', async () => {
    const r = await put(SUPERVISOR, 200);
    expect(r.status).toBe(403);
    expect(r.body.message).toBe('Fuera de tu grupo');
    expect(prospectos.actualizar).not.toHaveBeenCalled();
  });

  test('prospecto inexistente → 404', async () => {
    const r = await put(ASESOR, 999);
    expect(r.status).toBe(404);
  });

  test('error del servicio → 500', async () => {
    prospectos.actualizar.mockRejectedValue(new Error('ER_LOCK_WAIT_TIMEOUT'));
    const r = await put(ASESOR, 100);
    expect(r.status).toBe(500);
  });

  test('el número de orden llega limpio al servicio', async () => {
    const r = await put(ASESOR, 100, { prosp_orden_servicio: ' 42662 ' });
    expect(r.status).toBe(200);
    expect(prospectos.actualizar).toHaveBeenCalledWith(100, { prosp_orden_servicio: '42662' }, 10);
  });

  test('un número de orden con espacios por dentro → 422 sin escribir', async () => {
    const r = await put(ASESOR, 100, { prosp_orden_servicio: '42 662' });
    expect(r.status).toBe(422);
    expect(prospectos.actualizar).not.toHaveBeenCalled();
  });
});

describe('PUT /prospectos/:id/productos', () => {
  const PRODUCTOS = [{ prod_id: 10, es_principal: true, nota: null }];
  const put = async (user, id) =>
    request(await app(user)).put(`/api/sv/prospectos/${id}/productos`).send({ productos: PRODUCTOS });

  test('asesor con su prospecto → 200 y el servicio recibe su usuario', async () => {
    const r = await put(ASESOR, 100);
    expect(r.status).toBe(200);
    expect(prospectos.actualizarProductos).toHaveBeenCalledWith(100, PRODUCTOS, 10);
  });

  test('supervisor con un prospecto de otro grupo → 403 sin escribir', async () => {
    const r = await put(SUPERVISOR, 200);
    expect(r.status).toBe(403);
    expect(prospectos.actualizarProductos).not.toHaveBeenCalled();
  });

  test('prospecto inexistente → 404', async () => {
    const r = await put(ASESOR, 999);
    expect(r.status).toBe(404);
  });

  test('VALIDATION_ERROR del servicio → 422', async () => {
    prospectos.actualizarProductos.mockRejectedValue(Object.assign(new Error('Solo puede haber un producto principal'), { code: 'VALIDATION_ERROR' }));
    const r = await put(ASESOR, 100);
    expect(r.status).toBe(422);
  });

  test('error del servicio → 500', async () => {
    prospectos.actualizarProductos.mockRejectedValue(new Error('db caída'));
    const r = await put(ASESOR, 100);
    expect(r.status).toBe(500);
  });
});
