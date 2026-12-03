/**
 * prospectos.service (spec 2026-12-03): en Prenecesidad un cliente no nace descartado,
 * y el día de pago se edita con registro de cambios. Modelos simulados: nunca toca la base.
 */
jest.mock('../src/sv/models', () => ({
  sequelize: { transaction: jest.fn() },
  SvProspecto: { create: jest.fn(), findByPk: jest.fn() },
  SvProspectoProducto: { create: jest.fn(), findAll: jest.fn(), destroy: jest.fn() },
  SvProducto: { findAll: jest.fn() },
  SvCambioDato: { bulkCreate: jest.fn() },
  SvEstado: { findByPk: jest.fn() },
  SvArea: { findByPk: jest.fn() },
  SvPunto: { findByPk: jest.fn() },
  SvFuente: { findByPk: jest.fn() },
  SvPersona: {}, SvUsuario: {}, SvLista: {}, SvGestion: {}, SvResultado: {}, SvEmpresa: {}
}));
jest.mock('../src/sv/services/ventas.service', () => ({ areaRegistraVentas: jest.fn() }));

const M = require('../src/sv/models');
const prospectos = require('../src/sv/services/prospectos.service');

const t = { commit: jest.fn(), rollback: jest.fn() };

beforeEach(() => {
  jest.resetAllMocks();
  M.sequelize.transaction.mockResolvedValue(t);
  M.SvProspecto.create.mockResolvedValue({ prosp_id: 900 });
  M.SvProspecto.findByPk.mockResolvedValue({ prosp_id: 900 });
  M.SvProspectoProducto.findAll.mockResolvedValue([]);
  M.SvProducto.findAll.mockResolvedValue([]);
  M.SvArea.findByPk.mockImplementation(async (id) => ({ area_codigo: id === 1 ? 'PRENEC' : 'SVC' }));
});

describe('crear', () => {
  const BASE = { prosp_area_id: 1, prosp_grupo_id: 1, prosp_persona_id: 5, prosp_estado_id: 6 };
  const DESCARTADO = { estado_es_ganado: 0, estado_codigo: 'DESCARTADO' };

  test('en Prenecesidad un cliente no nace descartado: VALIDATION_ERROR y sin transacción', async () => {
    M.SvEstado.findByPk.mockResolvedValue(DESCARTADO);
    const e = await prospectos.crear(BASE, 7).catch((x) => x);
    expect(e.code).toBe('VALIDATION_ERROR');
    expect(e.message).toBe('Un cliente nuevo no puede quedar descartado: créalo y descártalo con una gestión para anotar el motivo');
    expect(M.SvEstado.findByPk).toHaveBeenCalledWith(6, { attributes: ['estado_es_ganado', 'estado_codigo'] });
    expect(M.SvArea.findByPk).toHaveBeenCalledWith(1, { attributes: ['area_codigo'] });
    expect(M.sequelize.transaction).not.toHaveBeenCalled();
    expect(M.SvProspecto.create).not.toHaveBeenCalled();
  });

  test('en otra área sí puede nacer descartado', async () => {
    M.SvEstado.findByPk.mockResolvedValue(DESCARTADO);
    await prospectos.crear({ ...BASE, prosp_area_id: 4, prosp_grupo_id: 4 }, 7);
    expect(M.SvProspecto.create).toHaveBeenCalledTimes(1);
  });

  test('los demás estados no consultan el área', async () => {
    M.SvEstado.findByPk.mockResolvedValue({ estado_es_ganado: 0, estado_codigo: 'NUEVO' });
    await prospectos.crear({ ...BASE, prosp_estado_id: 1 }, 7);
    expect(M.SvArea.findByPk).not.toHaveBeenCalled();
    expect(M.SvProspecto.create).toHaveBeenCalledTimes(1);
  });
});

describe('actualizar: día de pago', () => {
  let p;
  beforeEach(() => {
    p = { prosp_id: 900, prosp_prioridad: 3, prosp_dia_pago: null, update: jest.fn(async () => {}) };
    // Con lock: la lectura para escribir. Sin lock: obtenerCompleto al final.
    M.SvProspecto.findByPk.mockImplementation(async (id, opts) => (opts?.lock ? p : { prosp_id: id, completo: true }));
  });
  const filas = () => M.SvCambioDato.bulkCreate.mock.calls[0][0].map((f) => [f.cd_campo, f.cd_antes, f.cd_despues]);

  test('guarda el día y lo deja en el registro de cambios', async () => {
    await prospectos.actualizar(900, { prosp_dia_pago: 15 }, 10);
    expect(p.update).toHaveBeenCalledWith({ prosp_dia_pago: 15 }, { transaction: t });
    expect(filas()).toEqual([['prosp_dia_pago', null, '15']]);
  });

  test('vaciarlo lo deja en null y también se registra', async () => {
    p.prosp_dia_pago = 15;
    await prospectos.actualizar(900, { prosp_dia_pago: null }, 10);
    expect(p.update).toHaveBeenCalledWith({ prosp_dia_pago: null }, { transaction: t });
    expect(filas()).toEqual([['prosp_dia_pago', '15', null]]);
  });
});
