/**
 * gestiones.service.crear: la gestión queda a nombre de quien la registra.
 * Modelos, transacción y recuperación automática simulados (sin base).
 */
jest.mock('../src/utils/logger', () => ({ error: jest.fn(), warn: jest.fn(), info: jest.fn() }));
jest.mock('../src/sv/services/recuperacionAuto.service', () => ({ intentarRecuperacion: jest.fn() }));
jest.mock('../src/sv/models', () => {
  const t = { commit: jest.fn(), rollback: jest.fn() };
  return {
    sequelize:   { transaction: jest.fn(async () => t) },
    SvGestion:   { create: jest.fn(), findByPk: jest.fn(), findAndCountAll: jest.fn() },
    SvGestionFirma: { create: jest.fn(), findByPk: jest.fn() },
    SvProspecto: { findByPk: jest.fn(), update: jest.fn() },
    SvEstado:    { findByPk: jest.fn() },
    SvArea:      { findByPk: jest.fn() },
    SvResultado: {},
    SvUsuario:   {}
  };
});

const { sequelize, SvGestion, SvArea, SvGestionFirma } = require('../src/sv/models');
const { crear, historial, reglasCanal, firmaDe } = require('../src/sv/services/gestiones.service');

beforeEach(() => {
  jest.clearAllMocks();
  SvGestion.create.mockResolvedValue({ gest_id: 1 });
  SvGestion.findByPk.mockResolvedValue({ gest_id: 1, dataValues: {} });
  SvGestionFirma.create.mockResolvedValue({});
});

describe('gestiones.service.crear', () => {
  test('ignora gest_asesor_id del payload: queda a nombre de quien registra', async () => {
    await crear({ gest_prosp_id: 5, gest_asesor_id: 99, gest_canal: 'llamada' }, 7);
    expect(SvGestion.create).toHaveBeenCalledTimes(1);
    expect(SvGestion.create.mock.calls[0][0].gest_asesor_id).toBe(7);
  });

  test('sin gest_asesor_id en el payload usa el asesorId recibido', async () => {
    await crear({ gest_prosp_id: 5 }, 7);
    expect(SvGestion.create.mock.calls[0][0].gest_asesor_id).toBe(7);
  });
});

describe('gestiones.service.reglasCanal', () => {
  test.each(['llamada', 'correo'])('%s vale en cualquier área, sin firma y sin consultar', async (canal) => {
    expect(await reglasCanal(canal, 2)).toEqual({ permitido: true, exigeFirma: false });
    expect(SvArea.findByPk).not.toHaveBeenCalled();
  });

  test('whatsapp vale en Prenecesidad', async () => {
    SvArea.findByPk.mockResolvedValue({ area_codigo: 'PRENEC' });
    expect(await reglasCanal('whatsapp', 1)).toEqual({ permitido: true, exigeFirma: false });
    expect(SvArea.findByPk).toHaveBeenCalledWith(1, { attributes: ['area_codigo'] });
  });

  test('whatsapp no vale en otra área ni en un área que no existe', async () => {
    SvArea.findByPk.mockResolvedValue({ area_codigo: 'PREV-EMP' });
    expect(await reglasCanal('whatsapp', 2)).toEqual({ permitido: false, exigeFirma: false });
    SvArea.findByPk.mockResolvedValue(null);
    expect(await reglasCanal('whatsapp', 99)).toEqual({ permitido: false, exigeFirma: false });
  });

  test('presencial en Prenecesidad exige firma', async () => {
    SvArea.findByPk.mockResolvedValue({ area_codigo: 'PRENEC' });
    expect(await reglasCanal('presencial', 1)).toEqual({ permitido: true, exigeFirma: true });
    expect(SvArea.findByPk).toHaveBeenCalledWith(1, { attributes: ['area_codigo'] });
  });

  test('presencial en otra área o en un área que no existe no exige firma', async () => {
    SvArea.findByPk.mockResolvedValue({ area_codigo: 'PREV-EMP' });
    expect(await reglasCanal('presencial', 2)).toEqual({ permitido: true, exigeFirma: false });
    SvArea.findByPk.mockResolvedValue(null);
    expect(await reglasCanal('presencial', 99)).toEqual({ permitido: true, exigeFirma: false });
  });
});

const FIRMA = { imagen: 'data:image/png;base64,iVBORw0KGgo=', nombre: 'Marta Gómez' };

describe('gestiones.service.crear con firma', () => {
  test('guarda la firma con la misma transacción de la gestión', async () => {
    const t = await sequelize.transaction();
    await crear({ gest_prosp_id: 5, gest_canal: 'presencial', firma: FIRMA }, 7);
    expect(SvGestionFirma.create).toHaveBeenCalledWith(
      { gf_gest_id: 1, gf_imagen: FIRMA.imagen, gf_nombre: 'Marta Gómez' }, { transaction: t }
    );
    expect(t.commit).toHaveBeenCalled();
  });

  test('sin firma no crea ninguna', async () => {
    await crear({ gest_prosp_id: 5, gest_canal: 'llamada' }, 7);
    expect(SvGestionFirma.create).not.toHaveBeenCalled();
  });

  test('si la firma falla se deshace todo y el error sube', async () => {
    const t = await sequelize.transaction();
    SvGestionFirma.create.mockRejectedValue(new Error('falló la firma'));
    await expect(crear({ gest_prosp_id: 5, gest_canal: 'presencial', firma: FIRMA }, 7)).rejects.toThrow('falló la firma');
    expect(t.rollback).toHaveBeenCalled();
    expect(t.commit).not.toHaveBeenCalled();
  });
});

describe('gestiones.service.historial', () => {
  test('incluye la firma con nombre y fecha, sin la imagen', async () => {
    SvGestion.findAndCountAll.mockResolvedValue({ rows: [], count: 0 });
    await historial(5);
    const { include } = SvGestion.findAndCountAll.mock.calls[0][0];
    expect(include).toContainEqual({ model: SvGestionFirma, as: 'firma', attributes: ['gf_nombre', 'gf_created_at'] });
  });
});

describe('gestiones.service.firmaDe', () => {
  test('gestión que no existe → null, sin buscar la firma', async () => {
    SvGestion.findByPk.mockResolvedValue(null);
    expect(await firmaDe(99)).toBeNull();
    expect(SvGestionFirma.findByPk).not.toHaveBeenCalled();
  });

  test('gestión sin firma → firma null con el prospecto', async () => {
    SvGestion.findByPk.mockResolvedValue({ gest_id: 9, gest_prosp_id: 100 });
    SvGestionFirma.findByPk.mockResolvedValue(null);
    expect(await firmaDe(9)).toEqual({ gest_prosp_id: 100, firma: null });
  });

  test('con firma → nombre, fecha como texto e imagen', async () => {
    SvGestion.findByPk.mockResolvedValue({ gest_id: 9, gest_prosp_id: 100 });
    SvGestionFirma.findByPk.mockResolvedValue({ gf_nombre: 'Marta Gómez', gf_imagen: FIRMA.imagen, fecha: '2026-11-30 10:15' });
    expect(await firmaDe(9)).toEqual({
      gest_prosp_id: 100, firma: { nombre: 'Marta Gómez', fecha: '2026-11-30 10:15', imagen: FIRMA.imagen }
    });
    expect(SvGestion.findByPk).toHaveBeenCalledWith(9, { attributes: ['gest_id', 'gest_prosp_id'] });
    const [id, opts] = SvGestionFirma.findByPk.mock.calls[0];
    expect(id).toBe(9);
    expect(opts.raw).toBe(true);
    expect(JSON.stringify(opts.attributes)).toMatch(/DATE_FORMAT.*gf_created_at.*%Y-%m-%d %H:%i/);
  });
});
