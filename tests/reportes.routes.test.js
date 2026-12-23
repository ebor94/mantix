/** Quién puede ver cada reporte, con el svAreaGuard, el validate y el acceso.js reales. */
jest.mock('../src/utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
jest.mock('../src/sv/models', () => ({ SvUsuario: { findAll: jest.fn() }, SvGrupo: { findByPk: jest.fn() } }));
jest.mock('../src/sv/services/reportes.service', () => ({ dashboardArea: jest.fn(), reporteAsesor: jest.fn(), reporteEquipo: jest.fn(), gestionesDeAsesor: jest.fn(), vencidasDeAsesor: jest.fn() }));

const express = require('express');
const request = require('supertest');
const { Op } = require('sequelize');
const M = require('../src/sv/models');
const reportes = require('../src/sv/services/reportes.service');
const logger = require('../src/utils/logger');
const { svAreaGuard } = require('../src/sv/middleware/svAreaGuard');
const { capturarAsync } = require('../src/sv/utils/capturarAsync');
const { svErrorHandler } = require('../src/sv/middleware/svErrorHandler');
const { escuchar, cerrarTodos } = require('./helpers/servidorLocal');

// Grupo → área. El 1 y el 11 son de Prenecesidad (1); el 2 y el 5, de Empresariales (2);
// el 3 y el 13, de PAP (3); el 4, de SVC (4).
const GRUPOS = { 1: 1, 11: 1, 2: 2, 5: 2, 3: 3, 13: 3, 4: 4 };
const USUARIOS = [[7, 1], [8, 1], [9, 11], [20, 2], [21, 2], [25, 5], [30, 3], [31, 3], [39, 13], [40, 4]]
  .map(([usr_id, usr_grupo_id]) => ({ usr_id, usr_grupo_id, usr_area_id: GRUPOS[usr_grupo_id], usr_activo: 1 }));

const usuario = (rol_codigo, usr_id, extra = {}) => ({
  ...USUARIOS.find((u) => u.usr_id === usr_id), rol: { rol_codigo }, gruposExtra: [], areasExtra: [], ...extra
});
const areas = (...ids) => ({ areasExtra: ids.map((area_id) => ({ area_id })) });
const grupos = (...ids) => ({ gruposExtra: ids.map((grupo_id) => ({ grupo_id })) });

const ASESOR      = usuario('ASESOR', 7, { ...grupos(2), ...areas(2) }); // con acceso cruzado sigue viendo solo lo suyo
const AGENTE      = usuario('AGENTE_SVC', 7);
const SUPERVISOR  = usuario('SUPERVISOR', 7);
const MULTIGRUPO  = usuario('SUPERVISOR', 20, { ...grupos(2, 3, 4, 5), ...areas(2, 3, 4) }); // Supervisor Previsión (005, 007 y 010)
const COORDINADOR = usuario('COORDINADOR_PREVISION', 20, areas(3));
const JEFE_PAP    = usuario('JEFE_PAP', 30);
const ADMIN       = usuario('ADMIN_AREA', 7);
const ADMIN_COM   = usuario('ADMIN_AREA', 7, areas(2, 3));
const GERENTE     = usuario('GERENTE_GENERAL', 7, { usr_grupo_id: null, ...areas(1, 2, 3, 4) });
const GERENTE_1   = usuario('GERENTE_GENERAL', 7, { usr_grupo_id: null });
const DIRECTOR    = usuario('DIRECTOR_COMERCIAL', 20, areas(3, 4)); // todo menos Prenecesidad
// Jefes por área con un grupo asignado que no es de sus áreas.
const ADMIN_GRUPO    = usuario('ADMIN_AREA', 20, grupos(1));
const DIRECTOR_GRUPO = usuario('DIRECTOR_COMERCIAL', 20, { usr_area_id: null, usr_grupo_id: null, ...grupos(1) });
const DIRECTOR_CON_GRUPO = usuario('DIRECTOR_COMERCIAL', 20, { ...grupos(1), ...areas(3, 4) }); // áreas 2, 3, 4 y el grupo 1 (área 1)
const SUPER       = usuario('SUPER_ADMIN', 7, { usr_area_id: null, usr_grupo_id: null });
const OTRO_ROL    = usuario('ROL_NUEVO', 7);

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

const cumple = (cond, valor) => (cond?.[Op.in] ? cond[Op.in].includes(valor) : cond === valor);

beforeEach(() => {
  jest.resetAllMocks();
  M.SvUsuario.findAll.mockImplementation(async ({ where }) =>
    USUARIOS.filter((u) => Object.entries(where).every(([campo, cond]) => cumple(cond, u[campo]))));
  M.SvGrupo.findByPk.mockImplementation(async (id) => (GRUPOS[id] ? { grupo_id: id, grupo_area_id: GRUPOS[id] } : null));
  reportes.dashboardArea.mockResolvedValue({ kpis: {} });
  reportes.reporteAsesor.mockResolvedValue({ totales: {} });
  reportes.reporteEquipo.mockResolvedValue({ asesores: [] });
  reportes.gestionesDeAsesor.mockResolvedValue({ total: 4, items: [] });
  reportes.vencidasDeAsesor.mockResolvedValue({ total: 3, items: [] });
});
afterEach(cerrarTodos);

// Cada fila: rol, usuario, ids [propio, mismo grupo, otro grupo de la misma área, otra área] y estados.
const expandir = (tabla, columnas) => tabla.flatMap(([rol, user, ids, estados]) =>
  ids.map((id, i) => [rol, columnas[i], estados[i], user, id]));

const PERSONAS = ['el propio', 'uno de su grupo', 'uno de otro grupo de su área', 'uno de otra área'];
const ASESORES = expandir([
  ['ASESOR',                        ASESOR,      [7, 8, 9, 20],   [200, 403, 403, 403]],
  ['AGENTE_SVC',                    AGENTE,      [7, 8, 9, 20],   [200, 403, 403, 403]],
  ['SUPERVISOR',                    SUPERVISOR,  [7, 8, 9, 20],   [200, 200, 403, 403]],
  ['SUPERVISOR de varios grupos',   MULTIGRUPO,  [20, 21, 25, 8], [200, 200, 200, 403]],
  ['COORDINADOR_PREVISION',         COORDINADOR, [20, 21, 25, 8], [200, 200, 403, 403]],
  ['JEFE_PAP',                      JEFE_PAP,    [30, 31, 39, 8], [200, 200, 403, 403]],
  ['ADMIN_AREA',                    ADMIN,       [7, 8, 9, 20],   [200, 200, 200, 403]],
  ['ADMIN_AREA con otras áreas',    ADMIN_COM,   [7, 8, 9, 20],   [200, 200, 200, 200]],
  ['GERENTE_GENERAL',               GERENTE,     [7, 8, 9, 20],   [200, 200, 200, 200]],
  ['GERENTE_GENERAL de un área',    GERENTE_1,   [7, 8, 9, 20],   [200, 200, 200, 403]],
  ['DIRECTOR_COMERCIAL',            DIRECTOR,    [20, 21, 25, 8], [200, 200, 200, 403]],
  ['SUPER_ADMIN',                   SUPER,       [7, 8, 9, 20],   [200, 200, 200, 200]],
  ['un rol desconocido',            OTRO_ROL,    [7, 8, 9, 20],   [200, 403, 403, 403]]
], PERSONAS);

const EQUIPOS = ['el propio', 'otro de su área', 'uno de otra área', 'uno que no existe'];
const GRUPOS_POR_ROL = expandir([
  ['SUPERVISOR',                    SUPERVISOR,  [1, 11, 2, 99],  [200, 403, 403, 404]],
  ['SUPERVISOR de varios grupos',   MULTIGRUPO,  [2, 5, 1, 99],   [200, 200, 403, 404]],
  ['SUPERVISOR con áreas extra',    MULTIGRUPO,  [3, 13, 11, 99], [200, 403, 403, 404]],
  ['COORDINADOR_PREVISION',         COORDINADOR, [2, 5, 3, 99],   [200, 403, 403, 404]],
  ['ADMIN_AREA',                    ADMIN,       [1, 11, 2, 99],  [200, 200, 403, 404]],
  ['ADMIN_AREA con otras áreas',    ADMIN_COM,   [1, 11, 2, 99],  [200, 200, 200, 404]],
  ['GERENTE_GENERAL',               GERENTE,     [1, 11, 2, 99],  [200, 200, 200, 404]],
  ['GERENTE_GENERAL de un área',    GERENTE_1,   [1, 11, 2, 99],  [200, 200, 403, 404]],
  ['DIRECTOR_COMERCIAL',            DIRECTOR,    [2, 5, 1, 99],   [200, 200, 403, 404]],
  ['SUPER_ADMIN',                   SUPER,       [1, 11, 2, 99],  [200, 200, 200, 404]],
  ['ADMIN_AREA con su área',        ADMIN_GRUPO, [2, 5, 3, 99],   [200, 200, 403, 404]]
], EQUIPOS).concat(expandir([
  ['ADMIN_AREA de otra área',       ADMIN_GRUPO,    [1, 11, 13], [200, 403, 403]],
  ['DIRECTOR_COMERCIAL sin área',   DIRECTOR_GRUPO, [1, 11, 2],  [403, 403, 403]],
  ['DIRECTOR_COMERCIAL con un grupo de otra área', DIRECTOR_CON_GRUPO, [1, 2, 3], [403, 200, 200]]
], ['el que tiene asignado', 'otro del área de ese grupo', 'uno de otra área']));

describe('GET /asesor/:id', () => {
  test.each(ASESORES)('%s, %s → %i', async (_rol, _cual, estado, user, id) => {
    const r = await pedir(user, `asesor/${id}?desde=2026-11-01&hasta=2026-11-30`);
    expect(r.status).toBe(estado);
    expect(reportes.reporteAsesor).toHaveBeenCalledTimes(estado === 200 ? 1 : 0);
    if (estado === 200) expect(reportes.reporteAsesor.mock.calls[0][0]).toBe(id);
    else expect(r.body).toEqual({ success: false, error: 'FORBIDDEN', message: 'Fuera de tu alcance' });
  });

  test.each([['PanelDia y MisMetricas', ASESOR], ['PanelSvc', AGENTE], ['MisMetricasEmp', COORDINADOR]])('%s piden el propio: se ve sin consultar a nadie más', async (_n, user) => {
    const r = await pedir(user, `asesor/${user.usr_id}?mes=11&anio=2026`);
    expect(r.status).toBe(200);
    expect(reportes.reporteAsesor).toHaveBeenCalledWith(user.usr_id, { mes: 11, anio: 2026, desde: undefined, hasta: undefined });
    expect(M.SvUsuario.findAll).not.toHaveBeenCalled();
  });

  test('un asesor inactivo no está entre los accesibles, pero cada quien ve el suyo', async () => {
    M.SvUsuario.findAll.mockResolvedValue([]);
    expect((await pedir(SUPERVISOR, 'asesor/8')).status).toBe(403);
    expect((await pedir(SUPERVISOR, 'asesor/7')).status).toBe(200);
  });

  test('compara como número aunque los ids lleguen como texto', async () => {
    M.SvUsuario.findAll.mockResolvedValue([{ usr_id: '8' }]);
    expect((await pedir({ ...SUPERVISOR, usr_id: '7' }, 'asesor/8')).status).toBe(200);
    expect((await pedir({ ...SUPERVISOR, usr_id: '7' }, 'asesor/7')).status).toBe(200);
    expect((await pedir({ ...SUPERVISOR, usr_id: '7' }, 'asesor/80')).status).toBe(403);
  });
});

describe('GET /equipo', () => {
  test.each(GRUPOS_POR_ROL)('%s, %s → %i', async (_rol, _cual, estado, user, id) => {
    const r = await pedir(user, `equipo?grupo_id=${id}&desde=2026-11-01&hasta=2026-11-30`);
    expect(r.status).toBe(estado);
    expect(reportes.reporteEquipo).toHaveBeenCalledTimes(estado === 200 ? 1 : 0);
    if (estado === 200) expect(reportes.reporteEquipo.mock.calls[0][0].grupoId).toBe(id);
    if (estado === 403) expect(r.body).toEqual({ success: false, error: 'FORBIDDEN', message: 'Grupo fuera de tu alcance' });
    if (estado === 404) expect(r.body).toEqual({ success: false, error: 'NOT_FOUND', message: 'Grupo no encontrado' });
  });

  test.each([['ASESOR', ASESOR], ['AGENTE_SVC', AGENTE], ['un rol desconocido', OTRO_ROL]])('%s no ve ningún equipo, ni el suyo', async (_n, user) => {
    for (const id of [1, 11, 2, 99]) {
      const r = await pedir(user, `equipo?grupo_id=${id}`);
      expect(r.status).toBe(403);
      expect(r.body.message).toBe('Solo SUPERVISOR+ pueden ver el equipo');
    }
    expect(reportes.reporteEquipo).not.toHaveBeenCalled();
  });

  test.each([3, 13, 1, 99])('JEFE_PAP ve siempre el grupo PAP (pide el %i)', async (id) => {
    expect((await pedir(JEFE_PAP, `equipo?grupo_id=${id}`)).status).toBe(200);
    expect(reportes.reporteEquipo.mock.calls[0][0].grupoId).toBe(3);
  });

  test.each([
    ['SUPERVISOR de varios grupos', MULTIGRUPO, [2, 3, 4, 5]], ['SUPERVISOR', SUPERVISOR, [1]],
    ['COORDINADOR_PREVISION', usuario('COORDINADOR_PREVISION', 20, grupos(5)), [2, 5]], ['JEFE_PAP', JEFE_PAP, [3]],
    ['ADMIN_AREA', ADMIN, [1]], ['ADMIN_AREA con un grupo de otra área', ADMIN_GRUPO, [2, 1]],
    ['DIRECTOR_COMERCIAL', usuario('DIRECTOR_COMERCIAL', 20, { ...grupos(2, 3, 4), ...areas(3, 4) }), [2, 3, 4]]
  ])('el panel de %s abre todos sus grupos', async (_n, user, ids) => {
    for (const id of ids) expect((await pedir(user, `equipo?grupo_id=${id}`)).status).toBe(200);
    expect(reportes.reporteEquipo.mock.calls.map(([o]) => o.grupoId)).toEqual(ids);
  });

  test('compara como número aunque los ids lleguen como texto', async () => {
    expect((await pedir({ ...SUPERVISOR, usr_grupo_id: '1' }, 'equipo?grupo_id=1')).status).toBe(200);
    expect((await pedir({ ...ADMIN, usr_area_id: '1' }, 'equipo?grupo_id=11')).status).toBe(200);
    expect((await pedir({ ...ADMIN, usr_area_id: '1' }, 'equipo?grupo_id=2')).status).toBe(403);
  });
});

describe('GET /dashboard', () => {
  const alcance = () => {
    const { areaId, grupoId, asesorId } = reportes.dashboardArea.mock.calls[0][0].scope;
    return { areaId, grupoId, asesorId };
  };

  test.each([
    ['ASESOR', ASESOR, { areaId: 1, grupoId: 1, asesorId: 7 }], ['SUPERVISOR', SUPERVISOR, { areaId: 1, grupoId: 1, asesorId: null }],
    ['JEFE_PAP', JEFE_PAP, { areaId: 3, grupoId: 3, asesorId: null }], ['ADMIN_AREA', ADMIN, { areaId: 1, grupoId: null, asesorId: null }],
    ['SUPER_ADMIN', SUPER, { areaId: null, grupoId: null, asesorId: null }]
  ])('%s sin pedir nada ve su alcance de siempre', async (_n, user, esperado) => {
    expect((await pedir(user, 'dashboard?fecha=2026-11-24')).status).toBe(200);
    expect(alcance()).toEqual(esperado);
  });

  test.each([
    ['GERENTE_GENERAL', GERENTE, [1, 2, 3, 4]], ['GERENTE_GENERAL con una sola', GERENTE_1, [1]],
    ['DIRECTOR_COMERCIAL', DIRECTOR, [2, 3, 4]], ['DIRECTOR_COMERCIAL sin área (solo un grupo)', DIRECTOR_GRUPO, []]
  ])('%s sin pedir nada ve solo sus áreas', async (_n, user, esperado) => {
    expect((await pedir(user, 'dashboard?fecha=2026-11-24')).status).toBe(200);
    const { areaId, asesorId, grupoId } = alcance();
    expect([...areaId].sort((a, b) => a - b)).toEqual(esperado);
    expect([asesorId, grupoId]).toEqual([null, null]);
  });

  describe('asesor_id', () => {
    const SUPERVISORES = ASESORES.filter(([, , , user]) => ![ASESOR, AGENTE, OTRO_ROL].includes(user));

    test.each(SUPERVISORES)('%s, %s → %i', async (_rol, _cual, estado, user, id) => {
      const r = await pedir(user, `dashboard?asesor_id=${id}`);
      expect(r.status).toBe(estado);
      expect(reportes.dashboardArea).toHaveBeenCalledTimes(estado === 200 ? 1 : 0);
      if (estado === 200) expect(alcance().asesorId).toBe(id);
      else expect(r.body).toEqual({ success: false, error: 'FORBIDDEN', message: 'Fuera de tu alcance' });
    });
  });

  describe('grupo_id', () => {
    test.each(GRUPOS_POR_ROL)('%s, %s → %i', async (_rol, _cual, estado, user, id) => {
      const r = await pedir(user, `dashboard?grupo_id=${id}`);
      expect(r.status).toBe(estado);
      expect(reportes.dashboardArea).toHaveBeenCalledTimes(estado === 200 ? 1 : 0);
      if (estado === 200) expect(alcance()).toEqual(expect.objectContaining({ grupoId: id, asesorId: null }));
      if (estado === 403) expect(r.body.message).toBe('Grupo fuera de tu alcance');
      if (estado === 404) expect(r.body.message).toBe('Grupo no encontrado');
    });
  });

  describe('area_id', () => {
    test.each([
      ['ADMIN_AREA', 1, 200, ADMIN], ['ADMIN_AREA', 2, 403, ADMIN],
      ['ADMIN_AREA con otras áreas', 2, 200, ADMIN_COM], ['ADMIN_AREA con otras áreas', 4, 403, ADMIN_COM],
      ['GERENTE_GENERAL', 4, 200, GERENTE], ['GERENTE_GENERAL de un área', 2, 403, GERENTE_1],
      ['DIRECTOR_COMERCIAL', 4, 200, DIRECTOR], ['DIRECTOR_COMERCIAL', 1, 403, DIRECTOR],
      ['SUPER_ADMIN', 2, 200, SUPER],
      // Un grupo asignado no da su área completa.
      ['ADMIN_AREA con un grupo de otra área', 1, 403, ADMIN_GRUPO], ['DIRECTOR_COMERCIAL sin área', 1, 403, DIRECTOR_GRUPO],
      // Un área completa es más que sus grupos.
      ['SUPERVISOR', 1, 403, SUPERVISOR], ['SUPERVISOR de varios grupos', 3, 403, MULTIGRUPO],
      ['COORDINADOR_PREVISION', 2, 403, COORDINADOR], ['COORDINADOR_PREVISION', 3, 403, COORDINADOR]
    ])('%s pide el área %i → %i', async (_rol, id, estado, user) => {
      const r = await pedir(user, `dashboard?area_id=${id}`);
      expect(r.status).toBe(estado);
      expect(reportes.dashboardArea).toHaveBeenCalledTimes(estado === 200 ? 1 : 0);
      if (estado === 200) expect(alcance()).toEqual({ areaId: id, grupoId: null, asesorId: null });
      else expect(r.body).toEqual({ success: false, error: 'FORBIDDEN', message: 'Área fuera de tu alcance' });
    });
  });

  test.each([['ASESOR', ASESOR], ['AGENTE_SVC', AGENTE], ['un rol desconocido', OTRO_ROL]])('%s ve lo suyo aunque pida otra cosa', async (_n, user) => {
    for (const q of ['asesor_id=8', 'asesor_id=20', 'grupo_id=2', 'area_id=2', 'asesor_id=8&grupo_id=1&area_id=1', '']) {
      reportes.dashboardArea.mockClear();
      expect((await pedir(user, `dashboard?${q}`)).status).toBe(200);
      expect(alcance().asesorId).toBe(7);
    }
  });

  test.each(['grupo_id=1', 'area_id=1', 'grupo_id=13&area_id=1', 'grupo_id=99'])('JEFE_PAP sigue en el grupo PAP (%s)', async (q) => {
    expect((await pedir(JEFE_PAP, `dashboard?${q}`)).status).toBe(200);
    expect(alcance()).toEqual({ areaId: 3, grupoId: 3, asesorId: null });
  });

  test.each(['asesor_id=8&grupo_id=2', 'asesor_id=20&grupo_id=1', 'grupo_id=1&area_id=2', 'asesor_id=8&area_id=2'])('basta que uno de los pedidos esté fuera del alcance (%s)', async (q) => {
    expect((await pedir(ADMIN, `dashboard?${q}`)).status).toBe(403);
    expect(reportes.dashboardArea).not.toHaveBeenCalled();
  });

  test('los tres a la vez, si todos están a su alcance', async () => {
    expect((await pedir(ADMIN, 'dashboard?asesor_id=9&grupo_id=11&area_id=1')).status).toBe(200);
    expect(alcance()).toEqual({ areaId: 1, grupoId: 11, asesorId: 9 });
  });
});

describe('GET /equipo/gestiones', () => {
  const RANGO = 'desde=2026-12-01&hasta=2026-12-10';
  const JEFES = ASESORES.filter(([, , , user]) => ![ASESOR, AGENTE, OTRO_ROL].includes(user));

  test.each(JEFES)('%s, %s → %i', async (_rol, _cual, estado, user, id) => {
    const r = await pedir(user, `equipo/gestiones?asesor_id=${id}&${RANGO}`);
    expect(r.status).toBe(estado);
    expect(reportes.gestionesDeAsesor).toHaveBeenCalledTimes(estado === 200 ? 1 : 0);
    if (estado === 200) {
      expect(reportes.gestionesDeAsesor).toHaveBeenCalledWith(id, { desde: '2026-12-01', hasta: '2026-12-10', page: 1, limit: 20 });
    } else {
      expect(r.body).toEqual({ success: false, error: 'FORBIDDEN', message: 'Fuera de tu alcance' });
    }
  });

  test.each([['ASESOR', ASESOR], ['AGENTE_SVC', AGENTE], ['un rol desconocido', OTRO_ROL]])('%s no ve las gestiones de nadie, ni las suyas', async (_n, user) => {
    for (const id of [7, 8]) {
      const r = await pedir(user, `equipo/gestiones?asesor_id=${id}&${RANGO}`);
      expect(r.status).toBe(403);
      expect(r.body).toEqual({ success: false, error: 'FORBIDDEN', message: 'Solo SUPERVISOR+ pueden ver el equipo' });
    }
    expect(reportes.gestionesDeAsesor).not.toHaveBeenCalled();
  });

  test('un asesor inactivo no está entre los accesibles', async () => {
    M.SvUsuario.findAll.mockResolvedValue([]);
    expect((await pedir(SUPERVISOR, `equipo/gestiones?asesor_id=8&${RANGO}`)).status).toBe(403);
    expect(reportes.gestionesDeAsesor).not.toHaveBeenCalled();
  });

  test.each([
    ['sin asesor_id', RANGO],
    ['sin desde', 'asesor_id=8&hasta=2026-12-10'],
    ['sin hasta', 'asesor_id=8&desde=2026-12-01'],
    ['con limit mayor que 100', `asesor_id=8&${RANGO}&limit=101`],
    ['con una fecha que no es fecha', 'asesor_id=8&desde=ayer&hasta=2026-12-10']
  ])('%s → 422', async (_n, q) => {
    const r = await pedir(SUPERVISOR, `equipo/gestiones?${q}`);
    expect(r.status).toBe(422);
    expect(r.body.error).toBe('VALIDATION_ERROR');
    expect(reportes.gestionesDeAsesor).not.toHaveBeenCalled();
  });

  test('Desde mayor que Hasta → 422 sin consultar', async () => {
    const r = await pedir(SUPERVISOR, 'equipo/gestiones?asesor_id=8&desde=2026-12-10&hasta=2026-12-01');
    expect(r.status).toBe(422);
    expect(r.body).toEqual({ success: false, error: 'VALIDATION_ERROR', message: 'La fecha Desde no puede ser mayor que Hasta' });
    expect(reportes.gestionesDeAsesor).not.toHaveBeenCalled();
  });

  test('el mismo día en Desde y Hasta vale', async () => {
    expect((await pedir(SUPERVISOR, 'equipo/gestiones?asesor_id=8&desde=2026-12-10&hasta=2026-12-10')).status).toBe(200);
  });

  test('pasa la página y el tamaño pedidos, y responde lo del servicio', async () => {
    const datos = { desde: '2026-12-01', hasta: '2026-12-10', total: 45, page: 2, limit: 20, hasMore: true, items: [{ gest_id: 1 }] };
    reportes.gestionesDeAsesor.mockResolvedValue(datos);
    const r = await pedir(SUPERVISOR, `equipo/gestiones?asesor_id=8&${RANGO}&page=2&limit=20`);
    expect(r.status).toBe(200);
    expect(reportes.gestionesDeAsesor).toHaveBeenCalledWith(8, { desde: '2026-12-01', hasta: '2026-12-10', page: 2, limit: 20 });
    expect(r.body).toEqual({ success: true, data: datos });
  });

  test('deja en el log quién consultó, a qué asesor, el rango y el total', async () => {
    await pedir(SUPERVISOR, `equipo/gestiones?asesor_id=8&${RANGO}`);
    expect(logger.info).toHaveBeenCalledWith('[REPORTE_EQUIPO_GESTIONES] usr_id=7 asesor_id=8 desde=2026-12-01 hasta=2026-12-10 total=4');
  });

  test('un error del servicio llega al manejador de errores', async () => {
    reportes.gestionesDeAsesor.mockRejectedValue(new Error('se cayó la base'));
    const r = await pedir(SUPERVISOR, `equipo/gestiones?asesor_id=8&${RANGO}`);
    expect(r.status).toBe(500);
    expect(r.body.success).toBe(false);
  });
});

describe('GET /equipo/vencidas', () => {
  const JEFES = ASESORES.filter(([, , , user]) => ![ASESOR, AGENTE, OTRO_ROL].includes(user));
  // Un grupo que cada jefe alcanza: el suyo o, si no tiene, el 1 (gerentes y SUPER_ADMIN ven el área 1).
  const grupoDe = (user) => user.usr_grupo_id || 1;

  test.each(JEFES)('asesor: %s, %s → %i', async (_rol, _cual, estado, user, id) => {
    const r = await pedir(user, `equipo/vencidas?asesor_id=${id}&grupo_id=${grupoDe(user)}`);
    expect(r.status).toBe(estado);
    expect(reportes.vencidasDeAsesor).toHaveBeenCalledTimes(estado === 200 ? 1 : 0);
    if (estado === 403) expect(r.body).toEqual({ success: false, error: 'FORBIDDEN', message: 'Fuera de tu alcance' });
  });

  test.each(GRUPOS_POR_ROL)('grupo: %s, %s → %i', async (_rol, _cual, estado, user, id) => {
    const r = await pedir(user, `equipo/vencidas?asesor_id=${user.usr_id}&grupo_id=${id}`);
    expect(r.status).toBe(estado);
    expect(reportes.vencidasDeAsesor).toHaveBeenCalledTimes(estado === 200 ? 1 : 0);
    if (estado === 200) expect(reportes.vencidasDeAsesor).toHaveBeenCalledWith(user.usr_id, id, { page: 1, limit: 20 });
    if (estado === 403) expect(r.body).toEqual({ success: false, error: 'FORBIDDEN', message: 'Grupo fuera de tu alcance' });
    if (estado === 404) expect(r.body).toEqual({ success: false, error: 'NOT_FOUND', message: 'Grupo no encontrado' });
  });

  test.each([['ASESOR', ASESOR], ['AGENTE_SVC', AGENTE], ['un rol desconocido', OTRO_ROL]])('%s no ve las vencidas de nadie, ni las suyas', async (_n, user) => {
    for (const id of [7, 8]) {
      const r = await pedir(user, `equipo/vencidas?asesor_id=${id}&grupo_id=1`);
      expect(r.status).toBe(403);
      expect(r.body).toEqual({ success: false, error: 'FORBIDDEN', message: 'Solo SUPERVISOR+ pueden ver el equipo' });
    }
    expect(reportes.vencidasDeAsesor).not.toHaveBeenCalled();
  });

  test.each([3, 13, 1, 99])('JEFE_PAP ve siempre el grupo PAP (pide el %i)', async (id) => {
    expect((await pedir(JEFE_PAP, `equipo/vencidas?asesor_id=31&grupo_id=${id}`)).status).toBe(200);
    expect(reportes.vencidasDeAsesor).toHaveBeenCalledWith(31, 3, { page: 1, limit: 20 });
  });

  test('un asesor inactivo no está entre los accesibles', async () => {
    M.SvUsuario.findAll.mockResolvedValue([]);
    expect((await pedir(SUPERVISOR, 'equipo/vencidas?asesor_id=8&grupo_id=1')).status).toBe(403);
    expect(reportes.vencidasDeAsesor).not.toHaveBeenCalled();
  });

  test.each([
    ['sin asesor_id', 'grupo_id=1'],
    ['sin grupo_id', 'asesor_id=8'],
    ['con limit mayor que 50', 'asesor_id=8&grupo_id=1&limit=51'],
    ['con page 0', 'asesor_id=8&grupo_id=1&page=0'],
    ['con un asesor que no es número', 'asesor_id=ana&grupo_id=1']
  ])('%s → 422', async (_n, q) => {
    const r = await pedir(SUPERVISOR, `equipo/vencidas?${q}`);
    expect(r.status).toBe(422);
    expect(r.body.error).toBe('VALIDATION_ERROR');
    expect(reportes.vencidasDeAsesor).not.toHaveBeenCalled();
  });

  test('pasa la página y el tamaño pedidos, y responde lo del servicio', async () => {
    const datos = { hoy: '2026-12-23', total: 45, page: 2, limit: 20, hasMore: true, items: [{ prosp_id: 1 }] };
    reportes.vencidasDeAsesor.mockResolvedValue(datos);
    const r = await pedir(SUPERVISOR, 'equipo/vencidas?asesor_id=8&grupo_id=1&page=2&limit=20');
    expect(r.status).toBe(200);
    expect(reportes.vencidasDeAsesor).toHaveBeenCalledWith(8, 1, { page: 2, limit: 20 });
    expect(r.body).toEqual({ success: true, data: datos });
  });

  test('deja en el log quién consultó, a qué asesor, el grupo y el total', async () => {
    await pedir(SUPERVISOR, 'equipo/vencidas?asesor_id=8&grupo_id=1');
    expect(logger.info).toHaveBeenCalledWith('[REPORTE_EQUIPO_VENCIDAS] usr_id=7 asesor_id=8 grupo_id=1 total=3');
  });

  test('un error del servicio llega al manejador de errores', async () => {
    reportes.vencidasDeAsesor.mockRejectedValue(new Error('se cayó la base'));
    const r = await pedir(SUPERVISOR, 'equipo/vencidas?asesor_id=8&grupo_id=1');
    expect(r.status).toBe(500);
    expect(r.body.success).toBe(false);
  });
});
