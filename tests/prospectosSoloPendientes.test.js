/**
 * Filtro solo_pendientes de la lista de prospectos: lo usa la agenda de
 * Prenecesidad (spec 2026-12-22). Modelos simulados: nunca toca la base.
 */
jest.mock('../src/sv/models', () => ({
  sequelize: { transaction: jest.fn() },
  SvProspecto: { findAndCountAll: jest.fn() },
  SvProspectoProducto: {}, SvProducto: {}, SvPersona: {}, SvUsuario: {}, SvEstado: {},
  SvFuente: {}, SvPunto: {}, SvLista: {}, SvGestion: {}, SvResultado: {}, SvEmpresa: {},
  SvArea: {}, SvCambioDato: {}
}));
jest.mock('../src/sv/services/ventas.service', () => ({}));

const { Op } = require('sequelize');
const { SvProspecto } = require('../src/sv/models');
const { prospectos: v } = require('../src/sv/validations/crm.validation');
const svc = require('../src/sv/services/prospectos.service');

const SQL_NO_FINALES = '(SELECT estado_id FROM sv_cfg_estados_gestion WHERE estado_es_final = 0)';
const whereDe = () => SvProspecto.findAndCountAll.mock.calls[0][0].where;

beforeEach(() => {
  jest.clearAllMocks();
  SvProspecto.findAndCountAll.mockResolvedValue({ rows: [], count: 0 });
});

describe('esquema de la lista', () => {
  test('acepta solo_pendientes y lo convierte a booleano', () => {
    expect(v.list.validate({ solo_pendientes: 'true' }).value.solo_pendientes).toBe(true);
    expect(v.list.validate({ solo_pendientes: 'false' }).value.solo_pendientes).toBe(false);
    expect(v.list.validate({ solo_pendientes: 'quizas' }).error).toBeTruthy();
  });
});

describe('list con solo_pendientes', () => {
  test('agrega la condición de estados no finales en Op.and', async () => {
    const r = await svc.list({ scope: {}, filtros: { solo_pendientes: true, prox_gestion_fecha: '2026-12-22' } });
    const where = whereDe();
    expect(where.prosp_prox_gestion_fecha).toBe('2026-12-22');
    expect(where[Op.and]).toHaveLength(1);
    expect(where[Op.and][0].prosp_estado_id[Op.in].val).toBe(SQL_NO_FINALES);
    expect(r).toEqual({ items: [], total: 0, page: 1, limit: 20 });
  });

  test('también con el texto "true"', async () => {
    await svc.list({ scope: {}, filtros: { solo_pendientes: 'true' } });
    expect(whereDe()[Op.and][0].prosp_estado_id[Op.in].val).toBe(SQL_NO_FINALES);
  });

  test('no pisa otro filtro de estado', async () => {
    await svc.list({ scope: {}, filtros: { solo_pendientes: true, estado_id: 7 } });
    const where = whereDe();
    expect(where.prosp_estado_id).toBe(7);
    expect(where[Op.and][0].prosp_estado_id[Op.in].val).toBe(SQL_NO_FINALES);
  });

  test.each([[{}], [{ solo_pendientes: false }], [{ solo_pendientes: 'false' }]])('sin el filtro (%p) la lista no cambia', async (filtros) => {
    await svc.list({ scope: {}, filtros });
    expect(whereDe()[Op.and]).toBeUndefined();
    expect(whereDe().prosp_estado_id).toBeUndefined();
  });
});
