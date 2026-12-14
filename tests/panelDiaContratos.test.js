/** panelDia: contratos del mes del panel y "Completados hoy" del área y grupo del panel (spec 2026-12-14). */
jest.mock('../src/sv/models', () => ({
  sequelize: {}, SvProspecto: { findAll: jest.fn() }, SvGestion: { findAll: jest.fn() },
  SvProspectoProducto: {}, SvProducto: {}, SvPersona: {}, SvUsuario: {}, SvEstado: {},
  SvFuente: {}, SvPunto: {}, SvLista: {}, SvResultado: {}, SvEmpresa: {}
}));
jest.mock('../src/sv/services/ventas.service', () => ({ contratosDeProspectos: jest.fn() }));
jest.mock('../src/utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));

const M = require('../src/sv/models');
const ventas = require('../src/sv/services/ventas.service');
const logger = require('../src/utils/logger');
const { panelDia } = require('../src/sv/services/prospectos.service');

beforeEach(() => {
  jest.resetAllMocks();
  jest.useFakeTimers().setSystemTime(new Date('2026-12-01T01:30:00Z')); // 30 de nov, 8:30 p. m. en Colombia
  M.SvProspecto.findAll.mockResolvedValue([]);
  M.SvGestion.findAll.mockResolvedValue([]);
  ventas.contratosDeProspectos.mockResolvedValue(7);
});
afterEach(() => jest.useRealTimers());

const pedidoContratos = () => ventas.contratosDeProspectos.mock.calls[0][0];
const opcionesCompletados = () => M.SvGestion.findAll.mock.calls[0][0];
const prospectoDeCompletados = () => opcionesCompletados().include.find((i) => i.as === 'prospecto');

describe('panelDia: contratos_mes', () => {
  test('cuenta el mes del día de Colombia con el filtro del panel', async () => {
    const r = await panelDia({ scope: { crossArea: true }, areaId: '1', grupoId: '2', subproceso: 'nuevo' });
    expect(pedidoContratos()).toEqual({
      desde: '2026-11-01', hasta: '2026-11-30', areaId: 1, grupoId: 2, subproceso: 'nuevo'
    });
    expect(r.contratos_mes).toBe(7);
    expect(Object.keys(r).sort()).toEqual(['completados_hoy', 'contratos_mes', 'fecha', 'hoy', 'nuevos', 'urgentes']);
  });

  test('con fecha usa el mes de esa fecha, hasta su último día', async () => {
    await panelDia({ scope: { crossArea: true }, fecha: '2028-02-10' });
    expect(pedidoContratos()).toEqual({ desde: '2028-02-01', hasta: '2028-02-29' });
  });

  test('con alcance de supervisor y sin parámetros cuenta su grupo', async () => {
    await panelDia({ scope: { areaId: 1, grupoId: 2 } });
    expect(pedidoContratos()).toEqual({ desde: '2026-11-01', hasta: '2026-11-30', grupoId: 2 });
  });

  test('con alcance de asesor no cuenta: el asesor ve los suyos en su reporte personal', async () => {
    const r = await panelDia({ scope: { areaId: 1, grupoId: 2, asesorId: 9 }, areaId: '1', grupoId: '2' });
    expect(ventas.contratosDeProspectos).not.toHaveBeenCalled();
    expect(r.contratos_mes).toBeNull();
  });

  test('si el conteo falla, el panel sale con sus listas, contratos_mes en null y el error en el log', async () => {
    const lista = [{ prosp_id: 5 }];
    M.SvProspecto.findAll.mockResolvedValue(lista);
    ventas.contratosDeProspectos.mockRejectedValue(new Error('Lock wait timeout exceeded'));
    const r = await panelDia({ scope: { crossArea: true }, areaId: '1', grupoId: '2' });
    expect(r.contratos_mes).toBeNull();
    expect(r.urgentes).toBe(lista);
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('Lock wait timeout exceeded'));
  });
});

describe('panelDia: completados_hoy', () => {
  test('trae solo los prospectos del área, el grupo y el subproceso del panel, con su asesor', async () => {
    await panelDia({ scope: { crossArea: true }, areaId: '1', grupoId: '2', subproceso: 'nuevo' });
    expect(opcionesCompletados().where.gest_asesor_id).toBeUndefined();
    const inc = prospectoDeCompletados();
    expect(inc.where).toEqual({ prosp_area_id: 1, prosp_grupo_id: 2, prosp_subproceso: 'nuevo' });
    expect(inc.required).toBe(true);
    expect(inc.include).toContainEqual({ model: M.SvPersona, as: 'persona' });
    expect(inc.include).toContainEqual({ model: M.SvUsuario, as: 'asesor', attributes: ['usr_id', 'usr_nombre', 'usr_apellido'] });
  });

  test('al asesor le siguen saliendo solo sus gestiones, dentro del área y el grupo del panel', async () => {
    await panelDia({ scope: { areaId: 1, grupoId: 2, asesorId: 9 }, areaId: '1', grupoId: '2' });
    expect(opcionesCompletados().where.gest_asesor_id).toBe(9);
    expect(prospectoDeCompletados().where).toEqual({ prosp_area_id: 1, prosp_grupo_id: 2 });
  });
});
