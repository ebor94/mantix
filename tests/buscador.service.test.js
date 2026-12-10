/** buscador.service: búsqueda global, también por número de orden (spec 2026-12-09). */
jest.mock('../src/sv/models', () => ({
  SvPersona: { findAll: jest.fn() }, SvProspecto: { findAll: jest.fn() }, SvEstado: {}, SvUsuario: {}
}));
jest.mock('../src/sv/services/prospectos.service', () => ({ buildScopeWhere: jest.fn() }));

const { Op, fn, col } = require('sequelize');
const { SvPersona, SvProspecto, SvEstado, SvUsuario } = require('../src/sv/models');
const { buildScopeWhere } = require('../src/sv/services/prospectos.service');
const { buscar } = require('../src/sv/services/buscador.service');

const scope = { areaId: 2 };
const alcance = { prosp_activo: 1, prosp_area_id: 2 };
const prosp = (prosp_id, prosp_orden_servicio) => ({ prosp_id, prosp_orden_servicio });
const ids = (r) => r.prospectos.map((p) => p.prosp_id);
const llamadas = () => SvProspecto.findAll.mock.calls.map(([o]) => o);
const consultaOrden = () => llamadas().find((o) => o.where.prosp_orden_servicio);
const consultaNombre = () => llamadas().find((o) => !o.where.prosp_orden_servicio);

// Cada consulta de prospectos responde según sea la de orden o la de nombre.
function responder({ orden = [], nombre = [] } = {}) {
  SvProspecto.findAll.mockImplementation(async (o) => (o.where.prosp_orden_servicio ? orden : nombre));
}

beforeEach(() => {
  jest.resetAllMocks();
  buildScopeWhere.mockImplementation(() => ({ ...alcance }));
  SvPersona.findAll.mockResolvedValue([]);
  responder();
});

describe('búsqueda por número de orden', () => {
  test('con un número busca también por orden, con el alcance del usuario', async () => {
    await buscar({ q: '42662', scope, limit: 5 });
    expect(buildScopeWhere).toHaveBeenCalledWith(scope);
    expect(SvProspecto.findAll).toHaveBeenCalledTimes(2);
    const o = consultaOrden();
    expect(o.where).toEqual({ ...alcance, prosp_orden_servicio: { [Op.like]: '%42662%' } });
    expect(o.include).toEqual([
      { model: SvPersona, as: 'persona', required: true },
      { model: SvEstado, as: 'estado' },
      { model: SvUsuario, as: 'asesor', attributes: ['usr_id', 'usr_nombre', 'usr_apellido'] }
    ]);
    expect(o.order).toEqual([[fn('LENGTH', col('SvProspecto.prosp_orden_servicio')), 'ASC'], ['prosp_id', 'DESC']]);
    expect(o.limit).toBe(5);
  });

  test('la orden exacta va primero, luego nombre y teléfono, y al final las parciales', async () => {
    responder({ orden: [prosp(7, '42662'), prosp(5, '142662')], nombre: [prosp(9), prosp(5)] });
    expect(ids(await buscar({ q: '42662', scope, limit: 5 }))).toEqual([7, 9, 5]);
  });

  test('las órdenes parciales no tapan a los encontrados por teléfono', async () => {
    responder({ orden: [prosp(1, '42662'), prosp(2, '52662'), prosp(3, '62662')], nombre: [prosp(8)] });
    expect(ids(await buscar({ q: '2662', scope, limit: 3 }))).toEqual([8, 1, 2]);
  });

  test('la orden exacta se reconoce sin distinguir mayúsculas', async () => {
    responder({ orden: [prosp(4, 'OS-12')], nombre: [prosp(6)] });
    expect(ids(await buscar({ q: 'os-12', scope, limit: 5 }))).toEqual([4, 6]);
  });

  test('el total no pasa del límite', async () => {
    responder({ orden: [prosp(1, '42662'), prosp(2, '42662')], nombre: [prosp(3), prosp(4)] });
    expect(ids(await buscar({ q: '42662', scope, limit: 3 }))).toEqual([1, 2, 3]);
  });

  test('sin dígitos no busca por orden', async () => {
    responder({ nombre: [prosp(5)] });
    const r = await buscar({ q: 'Ana', scope, limit: 5 });
    expect(SvProspecto.findAll).toHaveBeenCalledTimes(1);
    expect(consultaOrden()).toBeUndefined();
    expect(ids(r)).toEqual([5]);
  });

  test('con un espacio por dentro no busca por orden', async () => {
    await buscar({ q: '426 62', scope, limit: 5 });
    expect(SvProspecto.findAll).toHaveBeenCalledTimes(1);
    expect(consultaOrden()).toBeUndefined();
  });

  test('con más de 20 caracteres no busca por orden', async () => {
    await buscar({ q: '1'.repeat(21), scope, limit: 5 });
    expect(SvProspecto.findAll).toHaveBeenCalledTimes(1);
    expect(consultaOrden()).toBeUndefined();
  });

  test('con 20 caracteres sí busca por orden', async () => {
    await buscar({ q: '1'.repeat(20), scope, limit: 5 });
    expect(consultaOrden().where.prosp_orden_servicio).toEqual({ [Op.like]: `%${'1'.repeat(20)}%` });
  });

  test('quita los espacios de alrededor del número', async () => {
    await buscar({ q: ' 42662 ', scope, limit: 5 });
    expect(consultaOrden().where.prosp_orden_servicio).toEqual({ [Op.like]: '%42662%' });
  });
});

describe('lo que no cambia', () => {
  test('con menos de 2 caracteres responde vacío sin consultar', async () => {
    const r = await buscar({ q: '4', scope, limit: 5 });
    expect(r).toEqual({ personas: [], prospectos: [], empresas: [], casos: [] });
    expect(SvProspecto.findAll).not.toHaveBeenCalled();
    expect(SvPersona.findAll).not.toHaveBeenCalled();
  });

  test('personas y prospectos por nombre se buscan como antes', async () => {
    SvPersona.findAll.mockResolvedValue([{ persona_id: 4 }]);
    responder({ nombre: [prosp(8)] });
    const r = await buscar({ q: '42662', scope, limit: 5 });
    expect(r).toEqual({ personas: [{ persona_id: 4 }], prospectos: [prosp(8)], empresas: [], casos: [] });
    const n = consultaNombre();
    expect(n.where).toEqual(alcance);
    expect(n.include[0].where[Op.or]).toEqual([
      { persona_nombre: { [Op.like]: '%42662%' } },
      { persona_apellido: { [Op.like]: '%42662%' } },
      { persona_telefono_norm: { [Op.like]: '%42662%' } }
    ]);
    expect(n.limit).toBe(5);
    expect(SvPersona.findAll.mock.calls[0][0].limit).toBe(5);
  });
});
