/** gestiones.crear + motivo de no compra (spec 2026-12-03): la regla corre antes de crear la gestión. */
jest.mock('../src/utils/logger', () => ({ error: jest.fn(), warn: jest.fn(), info: jest.fn() }));
jest.mock('../src/sv/services/recuperacionAuto.service', () => ({ intentarRecuperacion: jest.fn() }));
jest.mock('../src/sv/services/ventas.service', () => ({ registrarAlCerrar: jest.fn() }));
jest.mock('../src/sv/services/motivoNoCompra.service', () => ({ motivoDeLaGestion: jest.fn() }));
jest.mock('../src/sv/models', () => ({
  sequelize: { transaction: jest.fn() },
  SvGestion: { create: jest.fn(), findByPk: jest.fn() },
  SvProspecto: { findByPk: jest.fn(), update: jest.fn() },
  SvEstado: { findByPk: jest.fn() },
  SvResultado: {}, SvUsuario: {}
}));

const M = require('../src/sv/models');
const motivoNoCompra = require('../src/sv/services/motivoNoCompra.service');
const { crear } = require('../src/sv/services/gestiones.service');

const t = { commit: jest.fn(), rollback: jest.fn() };
const DESCARTADO = { estado_id: 6, estado_codigo: 'DESCARTADO', estado_es_final: 1, estado_es_ganado: 0 };
const INTERESADO = { estado_id: 3, estado_codigo: 'INTERESADO', estado_es_final: 0, estado_es_ganado: 0 };

beforeEach(() => {
  jest.resetAllMocks();
  M.sequelize.transaction.mockResolvedValue(t);
  M.SvGestion.create.mockResolvedValue({ gest_id: 77 });
  M.SvGestion.findByPk.mockResolvedValue({ gest_id: 77, dataValues: {} });
  M.SvProspecto.findByPk.mockResolvedValue({ prosp_id: 9, prosp_area_id: 1, prosp_prox_gestion_fecha: null });
  M.SvEstado.findByPk.mockImplementation(async (id) => (id === 6 ? DESCARTADO : INTERESADO));
  motivoNoCompra.motivoDeLaGestion.mockResolvedValue(null);
});

const creada = () => M.SvGestion.create.mock.calls[0][0];
const actualizado = () => M.SvProspecto.update.mock.calls[0]?.[0] ?? {};

test('pasa a la regla el motivo, el comentario, el estado nuevo y el cliente, en la transacción', async () => {
  await crear({ gest_prosp_id: 9, gest_estado_nuevo_id: 6, gest_motivo_no_compra: 'OTRO', gest_comentario: 'Se va del país' }, 7);
  expect(motivoNoCompra.motivoDeLaGestion).toHaveBeenCalledWith({
    motivo: 'OTRO', comentario: 'Se va del país', estadoNuevo: DESCARTADO, prospId: 9, transaction: t
  });
  expect(M.SvEstado.findByPk).toHaveBeenCalledWith(6, { transaction: t });
});

test('la regla se consulta antes de crear la gestión', async () => {
  await crear({ gest_prosp_id: 9, gest_estado_nuevo_id: 6, gest_motivo_no_compra: 'OTRO', gest_comentario: 'x' }, 7);
  expect(motivoNoCompra.motivoDeLaGestion.mock.invocationCallOrder[0])
    .toBeLessThan(M.SvGestion.create.mock.invocationCallOrder[0]);
});

test('el motivo queda en la gestión y en el cliente', async () => {
  motivoNoCompra.motivoDeLaGestion.mockResolvedValue('SITUACION_ECONOMICA');
  await crear({ gest_prosp_id: 9, gest_estado_nuevo_id: 6, gest_motivo_no_compra: 'SITUACION_ECONOMICA' }, 7);
  expect(creada().gest_motivo_no_compra).toBe('SITUACION_ECONOMICA');
  expect(actualizado()).toMatchObject({ prosp_estado_id: 6, prosp_motivo_no_compra: 'SITUACION_ECONOMICA' });
  expect(t.commit).toHaveBeenCalledTimes(1);
});

test('pasar a otro estado borra el motivo del cliente', async () => {
  await crear({ gest_prosp_id: 9, gest_estado_nuevo_id: 3 }, 7);
  expect(creada().gest_motivo_no_compra).toBeNull();
  expect(actualizado()).toMatchObject({ prosp_estado_id: 3, prosp_motivo_no_compra: null });
});

test('sin cambio de estado no lee estados ni toca el motivo del cliente', async () => {
  await crear({ gest_prosp_id: 9, gest_prox_fecha: '2026-12-10' }, 7);
  expect(M.SvEstado.findByPk).not.toHaveBeenCalled();
  expect(motivoNoCompra.motivoDeLaGestion.mock.calls[0][0].estadoNuevo).toBeNull();
  expect(actualizado()).not.toHaveProperty('prosp_motivo_no_compra');
});

test('un motivo vacío llega a la regla como null', async () => {
  await crear({ gest_prosp_id: 9, gest_estado_nuevo_id: 3, gest_motivo_no_compra: '' }, 7);
  expect(motivoNoCompra.motivoDeLaGestion.mock.calls[0][0].motivo).toBeNull();
});

test('si la regla rechaza, no se crea la gestión y se revierte', async () => {
  const e = Object.assign(new Error('Escoge el motivo de no compra. Si no ves ese campo, recarga GenFlow'), { code: 'VALIDATION_ERROR' });
  motivoNoCompra.motivoDeLaGestion.mockRejectedValue(e);
  await expect(crear({ gest_prosp_id: 9, gest_estado_nuevo_id: 6 }, 7)).rejects.toBe(e);
  expect(M.SvGestion.create).not.toHaveBeenCalled();
  expect(M.SvProspecto.update).not.toHaveBeenCalled();
  expect(t.rollback).toHaveBeenCalledTimes(1);
  expect(t.commit).not.toHaveBeenCalled();
});
