/** Reglas del motivo de no compra (spec 2026-12-03). Modelos simulados: nunca toca la base. */
jest.mock('../src/sv/models', () => ({
  SvProspecto: { findByPk: jest.fn() },
  SvArea: { findByPk: jest.fn() }
}));

const M = require('../src/sv/models');
const { motivoDeLaGestion } = require('../src/sv/services/motivoNoCompra.service');
const { MOTIVOS_NO_COMPRA } = require('../src/sv/utils/motivosNoCompra');

const t = { commit: jest.fn(), rollback: jest.fn() };
const DESCARTADO = { estado_id: 6, estado_codigo: 'DESCARTADO', estado_es_final: 1, estado_es_ganado: 0 };
const INTERESADO = { estado_id: 3, estado_codigo: 'INTERESADO', estado_es_final: 0, estado_es_ganado: 0 };
const regla = (extra = {}) => motivoDeLaGestion({
  motivo: null, comentario: null, estadoNuevo: DESCARTADO, prospId: 900, transaction: t, ...extra
});
const error = (p) => p.then(() => null, (e) => e);
const SOLO_PRENEC = 'El motivo de no compra solo se registra al descartar un cliente de Prenecesidad';

beforeEach(() => {
  jest.resetAllMocks();
  M.SvProspecto.findByPk.mockResolvedValue({ prosp_id: 900, prosp_area_id: 1 });
  M.SvArea.findByPk.mockImplementation(async (id) => ({ area_codigo: id === 1 ? 'PRENEC' : 'SVC' }));
});

describe('al descartar un cliente de Prenecesidad', () => {
  test.each(MOTIVOS_NO_COMPRA.filter((m) => m !== 'OTRO'))('con %s devuelve el motivo', async (m) => {
    expect(await regla({ motivo: m })).toBe(m);
  });

  test('lee el cliente y su área dentro de la transacción', async () => {
    await regla({ motivo: 'TRASLADO_RESTOS' });
    expect(M.SvProspecto.findByPk).toHaveBeenCalledWith(900, { transaction: t });
    expect(M.SvArea.findByPk).toHaveBeenCalledWith(1, { attributes: ['area_codigo'], transaction: t });
  });

  test('sin motivo → VALIDATION_ERROR con el aviso de recargar', async () => {
    const e = await error(regla());
    expect(e.code).toBe('VALIDATION_ERROR');
    expect(e.message).toBe('Escoge el motivo de no compra. Si no ves ese campo, recarga GenFlow');
  });

  test('«Otro» con comentario pasa', async () => {
    expect(await regla({ motivo: 'OTRO', comentario: 'Se muda a otra ciudad' })).toBe('OTRO');
  });

  test.each([[null], [undefined], [''], ['   ']])('«Otro» con comentario %p → VALIDATION_ERROR', async (comentario) => {
    const e = await error(regla({ motivo: 'OTRO', comentario }));
    expect(e.code).toBe('VALIDATION_ERROR');
    expect(e.message).toBe('Con «Otro», escribe el motivo en el comentario');
  });
});

describe('cuando no aplica', () => {
  test('sin descartar y sin motivo devuelve null sin consultar la base', async () => {
    expect(await regla({ estadoNuevo: INTERESADO })).toBeNull();
    expect(await regla({ estadoNuevo: null })).toBeNull();
    expect(M.SvProspecto.findByPk).not.toHaveBeenCalled();
    expect(M.SvArea.findByPk).not.toHaveBeenCalled();
  });

  test.each([['a otro estado', INTERESADO], ['sin cambio de estado', null]])('un motivo %s se rechaza sin consultar la base', async (_n, estadoNuevo) => {
    const e = await error(regla({ estadoNuevo, motivo: 'SITUACION_ECONOMICA' }));
    expect(e.code).toBe('VALIDATION_ERROR');
    expect(e.message).toBe(SOLO_PRENEC);
    expect(M.SvProspecto.findByPk).not.toHaveBeenCalled();
  });

  test('descartar en otra área no pide motivo', async () => {
    M.SvProspecto.findByPk.mockResolvedValue({ prosp_id: 901, prosp_area_id: 4 });
    expect(await regla()).toBeNull();
  });

  test('descartar en otra área con motivo se rechaza', async () => {
    M.SvProspecto.findByPk.mockResolvedValue({ prosp_id: 901, prosp_area_id: 4 });
    const e = await error(regla({ motivo: 'OTRO', comentario: 'x' }));
    expect(e.code).toBe('VALIDATION_ERROR');
    expect(e.message).toBe(SOLO_PRENEC);
  });

  test('si el cliente no existe, no pide motivo ni consulta el área', async () => {
    M.SvProspecto.findByPk.mockResolvedValue(null);
    expect(await regla()).toBeNull();
    expect(M.SvArea.findByPk).not.toHaveBeenCalled();
  });
});
