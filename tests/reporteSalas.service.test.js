/** Reporte de salas de velación (spec 2026-12-10). Solo lee, con SQL directo. */
jest.mock('../src/sv/models', () => ({ sequelize: { query: jest.fn() } }));
jest.mock('../src/sv/services/homenajesSala.repo', () => ({ registradosEntre: jest.fn() }));
jest.mock('../src/sv/services/datosServicio', () => ({ destinosDe: jest.fn() }));
jest.mock('../src/sv/services/reportesPrenec.service', () => ({ resumenGestiones: jest.fn() }));

const { sequelize } = require('../src/sv/models');
const repo = require('../src/sv/services/homenajesSala.repo');
const datosServicio = require('../src/sv/services/datosServicio');
const { resumenGestiones } = require('../src/sv/services/reportesPrenec.service');
const svc = require('../src/sv/services/reporteSalas.service');

const RANGO = { desde: '2026-12-01', hasta: '2026-12-05', grupos: null };

// Cada consulta se reconoce por un pedazo de su SQL.
const VINCULOS    = /WHERE sc\.sc_homenaje_sala_id IN \(:ids\)/;
const VISITAS     = /WHERE g\.gest_homenaje_sala_id IN \(:ids\)/;
const DE_CLIENTES = /WHERE sc\.sc_prosp_id IN \(:prospIds\)/;
const VENTAS      = /FROM sv_crm_ventas v/;

function responder({ vinculos = [], visitas = [], deClientes = [], ventas = [] } = {}) {
  sequelize.query.mockImplementation(async (sql) => {
    if (VINCULOS.test(sql)) return vinculos;
    if (VISITAS.test(sql)) return visitas;
    if (DE_CLIENTES.test(sql)) return deClientes;
    if (VENTAS.test(sql)) return ventas;
    throw new Error(`consulta inesperada: ${sql}`);
  });
}
const llamada = (re) => sequelize.query.mock.calls.find(([sql]) => re.test(sql));

const SERV = (id, extra = {}) => ({
  id, ingreso: '2026-12-03 10:00:00', sede_id: 2, sede_nombre: 'Sede Norte', sala_nombre: 'Sala 3',
  contrato: ` ${id}00 `, nombre_ser_querido: `Ser querido H360 ${id}`, ...extra
});
const VINC = (homenajeId, prospId, extra = {}) => ({
  sc_homenaje_sala_id: homenajeId, sc_prosp_id: prospId, prosp_grupo_id: 11,
  persona_nombre: 'Cliente', persona_apellido: `${prospId}`,
  atendio_nombre: 'Ana', atendio_apellido: 'Ruiz',
  estado_nombre: 'Seguimiento', estado_color_hex: '#C9A227', ...extra
});
const VISITA = (homenajeId, asesorId, nombre, apellido) => ({
  gest_homenaje_sala_id: homenajeId, gest_asesor_id: asesorId, usr_nombre: nombre, usr_apellido: apellido
});
const SIN_VENTAS = { cantidad: 0, total: 0 };

beforeEach(() => {
  jest.resetAllMocks();
  repo.registradosEntre.mockResolvedValue([]);
  datosServicio.destinosDe.mockResolvedValue({ porContrato: {}, erp_error: null });
  resumenGestiones.mockResolvedValue(new Map());
  responder();
});

describe('reporteSalas.filas', () => {
  test('sin servicios en el rango no hace más consultas', async () => {
    await expect(svc.filas(RANGO)).resolves.toEqual({ erp_error: null, filas: [] });
    expect(repo.registradosEntre).toHaveBeenCalledWith('2026-12-01 00:00:00', '2026-12-05 23:59:59', 2001);
    expect(sequelize.query).not.toHaveBeenCalled();
    expect(datosServicio.destinosDe).not.toHaveBeenCalled();
  });

  test('con más de 2000 servicios avisa sin armar filas', async () => {
    repo.registradosEntre.mockResolvedValue(Array.from({ length: 2001 }, (_, i) => SERV(i + 1)));
    await expect(svc.filas(RANGO)).resolves.toEqual({ demasiados: true });
    expect(svc.TOPE_FILAS).toBe(2000);
    expect(sequelize.query).not.toHaveBeenCalled();
  });

  test('un servicio con visitas: fila completa y asesores sin repetir, en el orden de su primera visita', async () => {
    repo.registradosEntre.mockResolvedValue([SERV(5)]);
    datosServicio.destinosDe.mockResolvedValue({
      erp_error: null,
      porContrato: { 500: { destino_final: { tipo: 'Cremación', lugar: 'Crematorio Central' }, ser_querido: 'Rosa Díaz' } }
    });
    responder({
      vinculos: [VINC(5, 40)],
      visitas: [VISITA(5, 8, 'Beto', 'Paz'), VISITA(5, 7, 'Ana', 'Ruiz'), VISITA(5, 8, 'Beto', 'Paz')]
    });
    resumenGestiones.mockResolvedValue(new Map([[40, { total: 4, ultima: { resultado_nombre: 'Interesado' } }]]));
    await expect(svc.filas(RANGO)).resolves.toEqual({
      erp_error: null,
      filas: [{
        homenaje_sala_id: 5,
        ingreso: '2026-12-03 10:00:00',
        sede: { id: 2, nombre: 'Sede Norte' },
        sala: 'Sala 3',
        ser_querido: 'Rosa Díaz',
        contrato: '500',
        destino_final: { tipo: 'Cremación', lugar: 'Crematorio Central' },
        gestion: 'con_visita',
        visitas: 3,
        asesores: ['Beto Paz', 'Ana Ruiz'],
        cliente: { prosp_id: 40, nombre: 'Cliente 40', ver_gestiones: true },
        ultimo_resultado: 'Interesado',
        estado: { nombre: 'Seguimiento', color: '#C9A227' },
        ventas: SIN_VENTAS
      }]
    });
    expect(datosServicio.destinosDe).toHaveBeenCalledWith([' 500 ']);
    expect(resumenGestiones).toHaveBeenCalledWith([40]);
  });

  test('atendido sin visita lleva a quien atendió; sin gestión va sin cliente ni asesor', async () => {
    repo.registradosEntre.mockResolvedValue([
      SERV(6),
      SERV(7, { contrato: null, sede_id: null, sede_nombre: null, sala_nombre: null })
    ]);
    responder({ vinculos: [VINC(6, 41, { estado_nombre: null })] });
    const { filas } = await svc.filas(RANGO);
    expect(filas[0]).toEqual({
      homenaje_sala_id: 6, ingreso: '2026-12-03 10:00:00', sede: { id: 2, nombre: 'Sede Norte' }, sala: 'Sala 3',
      ser_querido: 'Ser querido H360 6', contrato: '600', destino_final: null,
      gestion: 'atendido', visitas: 0, asesores: ['Ana Ruiz'],
      cliente: { prosp_id: 41, nombre: 'Cliente 41', ver_gestiones: true },
      ultimo_resultado: null, estado: null, ventas: SIN_VENTAS
    });
    expect(filas[1]).toEqual({
      homenaje_sala_id: 7, ingreso: '2026-12-03 10:00:00', sede: null, sala: null,
      ser_querido: 'Ser querido H360 7', contrato: null, destino_final: null,
      gestion: 'sin_gestion', visitas: 0, asesores: [], cliente: null,
      ultimo_resultado: null, estado: null, ventas: SIN_VENTAS
    });
  });

  test('con grupos, ver_gestiones es verdadero solo si el cliente es de uno de ellos', async () => {
    repo.registradosEntre.mockResolvedValue([SERV(5), SERV(6)]);
    responder({ vinculos: [VINC(5, 40, { prosp_grupo_id: '11' }), VINC(6, 41, { prosp_grupo_id: 3 })] });
    const { filas } = await svc.filas({ ...RANGO, grupos: [1, 11] });
    expect(filas.map((f) => f.cliente.ver_gestiones)).toEqual([true, false]);
  });

  test('pasa el aviso del ERP y deja el destino vacío', async () => {
    repo.registradosEntre.mockResolvedValue([SERV(5)]);
    datosServicio.destinosDe.mockResolvedValue({ porContrato: {}, erp_error: 'No se pudieron leer los datos del ERP.' });
    const r = await svc.filas(RANGO);
    expect(r.erp_error).toBe('No se pudieron leer los datos del ERP.');
    expect(r.filas[0].destino_final).toBeNull();
  });

  test('las consultas de ventas no esperan a que termine la lectura del ERP', async () => {
    repo.registradosEntre.mockResolvedValue([SERV(5)]);
    let terminarErp;
    datosServicio.destinosDe.mockReturnValue(new Promise((resolve) => { terminarErp = resolve; }));
    responder({
      vinculos: [VINC(5, 40)],
      deClientes: [{ sc_prosp_id: 40, id: 5, ingreso: '2026-12-03 10:00:00' }]
    });
    const pendiente = svc.filas(RANGO);
    await new Promise(setImmediate);
    expect(llamada(VENTAS)).toBeDefined();
    expect(llamada(DE_CLIENTES)).toBeDefined();
    terminarErp({ porContrato: { 500: { destino_final: 'Cremación', ser_querido: null } }, erp_error: null });
    const { filas, erp_error } = await pendiente;
    expect(erp_error).toBeNull();
    expect(filas).toHaveLength(1);
    expect(filas[0].destino_final).toBe('Cremación');
  });

  test('vínculos y visitas se piden una vez para todos los servicios', async () => {
    repo.registradosEntre.mockResolvedValue([SERV(5), SERV(6)]);
    await svc.filas(RANGO);
    expect(llamada(VINCULOS)[1].replacements).toEqual({ ids: [5, 6] });
    expect(llamada(VISITAS)[1].replacements).toEqual({ ids: [5, 6] });
    expect(llamada(VISITAS)[0]).toMatch(/ORDER BY g\.gest_fecha_hora, g\.gest_id/);
    expect(sequelize.query).toHaveBeenCalledTimes(2);
  });
});

describe('reporteSalas.filas: ventas de cada servicio', () => {
  test('cuentan desde el día del ingreso; la venta posterior a otro servicio del cliente es de ese otro', async () => {
    repo.registradosEntre.mockResolvedValue([SERV(5, { ingreso: '2026-12-03 18:00:00' })]);
    responder({
      vinculos: [VINC(5, 40)],
      deClientes: [
        { sc_prosp_id: 40, id: 5, ingreso: '2026-12-03 18:00:00' },
        { sc_prosp_id: 40, id: 9, ingreso: '2026-12-08 09:00:00' } // fuera del rango
      ],
      ventas: [
        { venta_prosp_id: 40, venta_fecha: '2026-12-02', venta_total: '100000.00' }, // antes del ingreso
        { venta_prosp_id: 40, venta_fecha: '2026-12-03', venta_total: '250000.00' }, // el mismo día
        { venta_prosp_id: 40, venta_fecha: '2026-12-07', venta_total: '50000.00' },
        { venta_prosp_id: 40, venta_fecha: '2026-12-08', venta_total: '900000.00' } // del servicio 9
      ]
    });
    const { filas } = await svc.filas(RANGO);
    expect(filas[0].ventas).toEqual({ cantidad: 2, total: 300000 });
    const [sql, opts] = llamada(VENTAS);
    expect(sql).toMatch(/v\.venta_anulada = 0/);
    expect(opts.replacements).toEqual({ prospIds: [40] });
    expect(llamada(DE_CLIENTES)[1].replacements).toEqual({ prospIds: [40] });
  });

  test('empate de día: gana el ingreso más tardío y, con la misma hora, el id mayor', async () => {
    repo.registradosEntre.mockResolvedValue([
      SERV(5, { ingreso: '2026-12-03 09:00:00' }), SERV(6, { ingreso: '2026-12-03 15:00:00' }),
      SERV(7, { ingreso: '2026-12-04 08:00:00' }), SERV(8, { ingreso: '2026-12-04 08:00:00' })
    ]);
    responder({
      vinculos: [VINC(5, 40), VINC(6, 40), VINC(7, 41), VINC(8, 41)],
      deClientes: [
        { sc_prosp_id: 40, id: 5, ingreso: '2026-12-03 09:00:00' },
        { sc_prosp_id: 40, id: 6, ingreso: '2026-12-03 15:00:00' },
        { sc_prosp_id: 41, id: 7, ingreso: '2026-12-04 08:00:00' },
        { sc_prosp_id: 41, id: 8, ingreso: '2026-12-04 08:00:00' }
      ],
      ventas: [
        { venta_prosp_id: 40, venta_fecha: '2026-12-03', venta_total: 10 },
        { venta_prosp_id: 41, venta_fecha: '2026-12-04', venta_total: 20 }
      ]
    });
    const { filas } = await svc.filas(RANGO);
    expect(Object.fromEntries(filas.map((f) => [f.homenaje_sala_id, f.ventas.cantidad]))).toEqual({ 5: 0, 6: 1, 7: 0, 8: 1 });
  });

  test('un servicio sin fecha de ingreso no rompe el reporte ni recibe ventas; la consulta lo excluye', async () => {
    repo.registradosEntre.mockResolvedValue([SERV(5, { ingreso: '2026-12-03 18:00:00' })]);
    responder({
      vinculos: [VINC(5, 40)],
      deClientes: [
        { sc_prosp_id: 40, id: 5, ingreso: '2026-12-03 18:00:00' },
        { sc_prosp_id: 40, id: 9, ingreso: null }
      ],
      ventas: [{ venta_prosp_id: 40, venta_fecha: '2026-12-04', venta_total: 70 }]
    });
    const { filas } = await svc.filas(RANGO);
    expect(filas[0].ventas).toEqual({ cantidad: 1, total: 70 });
    expect(llamada(DE_CLIENTES)[0]).toMatch(/h\.created_at IS NOT NULL/);
  });

  test('sin clientes vinculados no busca ventas ni gestiones', async () => {
    repo.registradosEntre.mockResolvedValue([SERV(5)]);
    await svc.filas(RANGO);
    expect(llamada(VENTAS)).toBeUndefined();
    expect(llamada(DE_CLIENTES)).toBeUndefined();
    expect(resumenGestiones).not.toHaveBeenCalled();
  });
});

describe('reporteSalas.enOrden', () => {
  test('deja las filas de los ids en ese orden y omite los que no están', () => {
    const filas = [{ homenaje_sala_id: 1 }, { homenaje_sala_id: 2 }, { homenaje_sala_id: 3 }];
    expect(svc.enOrden(filas, [3, 99, 1])).toEqual([{ homenaje_sala_id: 3 }, { homenaje_sala_id: 1 }]);
  });
});
