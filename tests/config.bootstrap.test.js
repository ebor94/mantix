jest.mock('../src/sv/models', () => ({
  SvArea: { findByPk: jest.fn() },
  SvGrupo: { findAll: jest.fn() },
  SvProducto: { findAll: jest.fn() },
  SvEstado: { findAll: jest.fn() },
  SvResultado: { findAll: jest.fn() },
  SvFuente: { findAll: jest.fn() },
  SvPunto: { findAll: jest.fn() },
  SvTipoEmpresa: { findAll: jest.fn() }
}));

const { Op } = require('sequelize');
const M = require('../src/sv/models');
const { getBootstrap } = require('../src/sv/services/config.service');

beforeEach(() => {
  jest.resetAllMocks();
  M.SvArea.findByPk.mockResolvedValue({ area_id: 1 });
  for (const m of ['SvGrupo', 'SvProducto', 'SvEstado', 'SvResultado', 'SvFuente', 'SvPunto', 'SvTipoEmpresa']) {
    M[m].findAll.mockResolvedValue([]);
  }
});

describe('getBootstrap: puntos por área', () => {
  it('pide los puntos activos que no tienen área o que son del área pedida', async () => {
    await getBootstrap(1);
    expect(M.SvPunto.findAll).toHaveBeenCalledWith({
      where: { punto_activo: 1, [Op.or]: [{ punto_area_id: null }, { punto_area_id: 1 }] },
      order: [['punto_codigo', 'ASC']]
    });
  });

  it('devuelve los puntos que encontró', async () => {
    const puntos = [{ punto_codigo: 'GC' }, { punto_codigo: 'TELE' }];
    M.SvPunto.findAll.mockResolvedValue(puntos);
    expect((await getBootstrap(1)).puntos).toBe(puntos);
  });

  it('si el área no existe no consulta los puntos', async () => {
    M.SvArea.findByPk.mockResolvedValue(null);
    expect(await getBootstrap(99)).toBeNull();
    expect(M.SvPunto.findAll).not.toHaveBeenCalled();
  });
});
