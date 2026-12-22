/**
 * Las agendas cuentan y listan solo prospectos pendientes (spec 2026-12-22).
 * Modelos simulados: nunca toca la base.
 */
const util = require('util');
const { Op } = require('sequelize');

const mockEv    = { findAll: jest.fn() };
const mockAsis  = { findAll: jest.fn() };
const mockProsp = { findAll: jest.fn() };
const mockUsr   = { findAll: jest.fn(), findByPk: jest.fn() };
const mockEstado = {}, mockPersona = {}, mockEmpresa = {};

jest.mock('../src/sv/models', () => ({
  SvEventoAgenda: mockEv, SvEventoAsistente: mockAsis,
  SvProspecto: mockProsp, SvUsuario: mockUsr,
  SvEstado: mockEstado, SvPersona: mockPersona, SvEmpresa: mockEmpresa
}));
jest.mock('../src/sv/utils/acceso', () => ({
  grupoIdsAccesibles: jest.fn(() => [3, 4]),
  usuariosAccesibles: jest.fn()
}));

const svc = require('../src/sv/services/agenda.service');
const acceso = require('../src/sv/utils/acceso');
const { estadosNoFinales } = require('../src/sv/utils/estadosNoFinales');

const SQL_NO_FINALES = '(SELECT estado_id FROM sv_cfg_estados_gestion WHERE estado_es_final = 0)';
const asesor = { usr_id: 10, rol: { rol_codigo: 'ASESOR' } };
const jefe = { usr_id: 20, rol: { rol_codigo: 'COORDINADOR_PREVISION' } };

beforeEach(() => {
  jest.clearAllMocks();
  acceso.usuariosAccesibles.mockResolvedValue([10, 11]);
  mockAsis.findAll.mockResolvedValue([]);
  mockUsr.findAll.mockResolvedValue([{ usr_id: 10 }, { usr_id: 11 }]);
  mockProsp.findAll.mockResolvedValue([]);
  mockEv.findAll.mockResolvedValue([]);
});

describe('estadosNoFinales', () => {
  test('es la subconsulta de los estados que no son finales', () => {
    expect(estadosNoFinales().val).toBe(SQL_NO_FINALES);
  });
});

describe('agenda: solo prospectos pendientes', () => {
  test('listarDia pide los prospectos del día con estado no final', async () => {
    await svc.listarDia({ fecha: '2026-12-22', actor: asesor });
    const { where } = mockProsp.findAll.mock.calls[0][0];
    expect(where).toMatchObject({ prosp_prox_gestion_fecha: '2026-12-22', prosp_activo: 1, prosp_asesor_id: 10 });
    expect(where.prosp_estado_id[Op.in].val).toBe(SQL_NO_FINALES);
  });

  test('listarDia de un supervisor: sus grupos y también solo pendientes', async () => {
    await svc.listarDia({ fecha: '2026-12-22', actor: jefe });
    const { where } = mockProsp.findAll.mock.calls[0][0];
    expect(where.prosp_grupo_id).toEqual({ [Op.in]: [3, 4] });
    expect(where.prosp_estado_id[Op.in].val).toBe(SQL_NO_FINALES);
  });

  test('listarMes cuenta los prospectos del mes con estado no final', async () => {
    await svc.listarMes({ anio: 2026, mes: 12, actor: asesor });
    const { where } = mockProsp.findAll.mock.calls[0][0];
    expect(where).toMatchObject({ prosp_activo: 1, prosp_asesor_id: 10 });
    expect(where.prosp_prox_gestion_fecha).toEqual({ [Op.between]: ['2026-12-01', '2026-12-31'] });
    expect(where.prosp_estado_id[Op.in].val).toBe(SQL_NO_FINALES);
  });

  test('listarMes devuelve el mismo agregado por día que antes', async () => {
    mockProsp.findAll.mockResolvedValue([{ fecha: '2026-12-22', total: '2' }]);
    const r = await svc.listarMes({ anio: 2026, mes: 12, actor: asesor });
    expect(r['2026-12-22']).toEqual({ gestiones: 2, eventos: 0, total: 2 });
  });

  test('los eventos no llevan la condición de estado', async () => {
    await svc.listarDia({ fecha: '2026-12-22', actor: asesor });
    await svc.listarMes({ anio: 2026, mes: 12, actor: asesor });
    expect(mockEv.findAll).toHaveBeenCalled();
    const consultasEventos = util.inspect(mockEv.findAll.mock.calls, { depth: 12 });
    expect(consultasEventos).not.toMatch(/estado_es_final|prosp_estado_id/);
  });
});
