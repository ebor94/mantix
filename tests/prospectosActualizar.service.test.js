/**
 * prospectos.service.actualizar: datos comerciales con registro de cambios.
 * Modelos simulados con jest.mock: nunca toca la base.
 */
jest.mock('../src/sv/models', () => ({
  sequelize: { transaction: jest.fn() },
  SvProspecto: { findByPk: jest.fn() },
  SvPunto: { findByPk: jest.fn() },
  SvFuente: { findByPk: jest.fn() },
  SvCambioDato: { bulkCreate: jest.fn() },
  SvProspectoProducto: {}, SvProducto: {}, SvPersona: {}, SvUsuario: {}, SvEstado: {},
  SvLista: {}, SvGestion: {}, SvResultado: {}, SvEmpresa: {}
}));
jest.mock('../src/sv/services/ventas.service', () => ({ areaRegistraVentas: jest.fn() }));

const M = require('../src/sv/models');
const prospectos = require('../src/sv/services/prospectos.service');

const t = { commit: jest.fn(), rollback: jest.fn() };
const PUNTOS = { 1: 'Gran Colombia', 2: 'Telemercadeo' };
const FUENTES = { 3: 'Referido' };

let p;
beforeEach(() => {
  jest.resetAllMocks();
  M.sequelize.transaction.mockResolvedValue(t);
  p = {
    prosp_id: 900, prosp_prioridad: 3, prosp_zona_pap: null, prosp_nota_inicial: 'Llamar en la tarde',
    prosp_punto_id: 1, prosp_fuente_id: null, prosp_prox_gestion_fecha: null,
    update: jest.fn(async () => {})
  };
  // Con lock: la lectura para escribir. Sin lock: obtenerCompleto al final.
  M.SvProspecto.findByPk.mockImplementation(async (id, opts) => (opts?.lock ? (id === 900 ? p : null) : { prosp_id: id, completo: true }));
  M.SvPunto.findByPk.mockImplementation(async (id) => (PUNTOS[id] ? { punto_nombre: PUNTOS[id] } : null));
  M.SvFuente.findByPk.mockImplementation(async (id) => (FUENTES[id] ? { fuente_nombre: FUENTES[id] } : null));
});

const filas = () => M.SvCambioDato.bulkCreate.mock.calls[0][0].map((f) => [f.cd_campo, f.cd_antes, f.cd_despues]);

describe('actualizar', () => {
  test('lee con bloqueo en la transacción, guarda solo los editables y devuelve la ficha completa', async () => {
    const r = await prospectos.actualizar(900, { prosp_prioridad: 2, prosp_estado_id: 9 }, 10);
    expect(M.SvProspecto.findByPk).toHaveBeenCalledWith(900, { transaction: t, lock: true });
    expect(p.update).toHaveBeenCalledWith({ prosp_prioridad: 2 }, { transaction: t });
    expect(t.commit).toHaveBeenCalledTimes(1);
    expect(r).toEqual({ prosp_id: 900, completo: true });
  });

  test('registra prioridad y nota con el usuario, en la transacción', async () => {
    await prospectos.actualizar(900, { prosp_prioridad: 2, prosp_nota_inicial: 'Llamar en la mañana' }, 10);
    expect(M.SvCambioDato.bulkCreate).toHaveBeenCalledWith([
      { cd_entidad: 'prospecto', cd_entidad_id: 900, cd_campo: 'prosp_prioridad', cd_antes: '3', cd_despues: '2', cd_usr_id: 10 },
      { cd_entidad: 'prospecto', cd_entidad_id: 900, cd_campo: 'prosp_nota_inicial', cd_antes: 'Llamar en la tarde', cd_despues: 'Llamar en la mañana', cd_usr_id: 10 }
    ], { transaction: t });
  });

  test('punto y fuente se registran con su nombre', async () => {
    await prospectos.actualizar(900, { prosp_punto_id: 2, prosp_fuente_id: 3 }, 10);
    expect(filas()).toEqual([
      ['prosp_punto_id', 'Gran Colombia', 'Telemercadeo'],
      ['prosp_fuente_id', null, 'Referido']
    ]);
    expect(M.SvPunto.findByPk).toHaveBeenCalledWith(2, { attributes: ['punto_nombre'], transaction: t });
  });

  test('quitar el punto deja cd_despues en null', async () => {
    await prospectos.actualizar(900, { prosp_punto_id: null }, 10);
    expect(filas()).toEqual([['prosp_punto_id', 'Gran Colombia', null]]);
  });

  test('sin cambio de punto ni fuente no busca sus nombres', async () => {
    await prospectos.actualizar(900, { prosp_punto_id: 1, prosp_prioridad: 1 }, 10);
    expect(M.SvPunto.findByPk).not.toHaveBeenCalled();
    expect(M.SvFuente.findByPk).not.toHaveBeenCalled();
  });

  test('cambiar la próxima gestión guarda pero no deja registro', async () => {
    await prospectos.actualizar(900, { prosp_prox_gestion_fecha: '2026-12-01', prosp_prox_gestion_hora: '10:00' }, 10);
    expect(p.update).toHaveBeenCalledWith({ prosp_prox_gestion_fecha: '2026-12-01', prosp_prox_gestion_hora: '10:00' }, { transaction: t });
    expect(M.SvCambioDato.bulkCreate).not.toHaveBeenCalled();
    expect(t.commit).toHaveBeenCalledTimes(1);
  });

  test('el número de orden se guarda y queda en el registro de cambios', async () => {
    await prospectos.actualizar(900, { prosp_orden_servicio: '42662' }, 10);
    expect(p.update).toHaveBeenCalledWith({ prosp_orden_servicio: '42662' }, { transaction: t });
    expect(filas()).toEqual([['prosp_orden_servicio', null, '42662']]);
  });

  test('borrar el número de orden lo deja en null', async () => {
    p.prosp_orden_servicio = '42662';
    await prospectos.actualizar(900, { prosp_orden_servicio: '' }, 10);
    expect(p.update).toHaveBeenCalledWith({ prosp_orden_servicio: null }, { transaction: t });
    expect(filas()).toEqual([['prosp_orden_servicio', '42662', null]]);
  });

  test('el mismo número de orden no deja registro', async () => {
    p.prosp_orden_servicio = '42662';
    await prospectos.actualizar(900, { prosp_orden_servicio: '42662' }, 10);
    expect(M.SvCambioDato.bulkCreate).not.toHaveBeenCalled();
  });

  test('el número de orden de parque se guarda tal cual, con el cero, y queda en el registro de cambios', async () => {
    await prospectos.actualizar(900, { prosp_orden_parque: '024132' }, 10);
    expect(p.update).toHaveBeenCalledWith({ prosp_orden_parque: '024132' }, { transaction: t });
    expect(filas()).toEqual([['prosp_orden_parque', null, '024132']]);
  });

  test('borrar el número de orden de parque lo deja en null', async () => {
    p.prosp_orden_parque = '024132';
    await prospectos.actualizar(900, { prosp_orden_parque: '' }, 10);
    expect(p.update).toHaveBeenCalledWith({ prosp_orden_parque: null }, { transaction: t });
    expect(filas()).toEqual([['prosp_orden_parque', '024132', null]]);
  });

  test('si falla el registro, el cambio se revierte', async () => {
    M.SvCambioDato.bulkCreate.mockRejectedValue(new Error('db caída'));
    await expect(prospectos.actualizar(900, { prosp_prioridad: 1 }, 10)).rejects.toThrow('db caída');
    expect(t.rollback).toHaveBeenCalledTimes(1);
    expect(t.commit).not.toHaveBeenCalled();
  });

  test('prospecto inexistente → NOT_FOUND y revertido', async () => {
    const e = await prospectos.actualizar(999, { prosp_prioridad: 1 }, 10).catch((x) => x);
    expect(e.code).toBe('NOT_FOUND');
    expect(t.rollback).toHaveBeenCalledTimes(1);
  });
});
