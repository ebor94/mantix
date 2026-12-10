/** Gestiones de un asesor para el panel del supervisor (spec 2026-12-10). SQL directo, solo lee. */
jest.mock('../src/sv/services/ventas.service', () => ({ metricasPorAsesor: jest.fn(), areaRegistraVentas: jest.fn() }));
jest.mock('../src/sv/models', () => ({ sequelize: { query: jest.fn() } }));

const { QueryTypes } = require('sequelize');
const M = require('../src/sv/models');
const reportes = require('../src/sv/services/reportes.service');

const RANGO = { desde: '2026-12-01', hasta: '2026-12-10', page: 1, limit: 20 };

// Cada consulta se reconoce por un pedazo de su SQL.
const TOTAL = /SELECT COUNT\(\*\) AS total/;
const FILAS = /LIMIT :limit OFFSET :offset/;

function responder({ total = 0, filas = [] } = {}) {
  M.sequelize.query.mockImplementation(async (sql) => {
    if (FILAS.test(sql)) return filas;
    if (TOTAL.test(sql)) return [{ total }];
    throw new Error(`consulta inesperada: ${sql}`);
  });
}
const llamada = (re) => M.sequelize.query.mock.calls.find(([sql]) => re.test(sql));

const FILA = {
  gest_id: 501, gest_prosp_id: 12, gest_fecha_hora: new Date('2026-12-10T15:20:00Z'), gest_canal: 'llamada',
  gest_comentario: 'Pidió que la llamen el lunes', gest_duracion_seg: 95,
  gest_prox_fecha: '2026-12-14', gest_prox_hora: '09:00:00', gest_motivo_no_compra: null,
  resultado_nombre: 'Interesado', resultado_es_positivo: 1,
  estado_nombre: 'Interesado', estado_color_hex: '#1A5C8A', gf_nombre: null,
  persona_nombre: 'Ana', persona_apellido: 'Ruiz', persona_telefono_principal: '3001234567', area_codigo: 'PRENEC'
};

beforeEach(() => {
  jest.resetAllMocks();
  responder();
});

describe('gestionesDeAsesor', () => {
  test('cuenta y pide la página con la misma condición del conteo del panel', async () => {
    responder({ total: 3, filas: [FILA] });
    await reportes.gestionesDeAsesor(7, RANGO);
    for (const re of [TOTAL, FILAS]) {
      const [sql, opts] = llamada(re);
      expect(sql).toContain('g.gest_asesor_id = :asesorId AND g.gest_fecha_hora BETWEEN :inicio AND :fin');
      expect(opts.replacements).toEqual(expect.objectContaining({
        asesorId: 7, inicio: '2026-12-01 00:00:00', fin: '2026-12-10 23:59:59'
      }));
      expect(opts.type).toBe(QueryTypes.SELECT);
    }
  });

  test('ordena de la más reciente a la más antigua', async () => {
    responder({ total: 1, filas: [FILA] });
    await reportes.gestionesDeAsesor(7, RANGO);
    expect(llamada(FILAS)[0]).toMatch(/ORDER BY g\.gest_fecha_hora DESC, g\.gest_id DESC/);
  });

  test('trae resultado, estado, firma, cliente y área con LEFT JOIN', async () => {
    responder({ total: 1, filas: [FILA] });
    await reportes.gestionesDeAsesor(7, RANGO);
    const sql = llamada(FILAS)[0];
    for (const join of [
      'LEFT JOIN sv_cfg_resultados_gestion r ON r.resultado_id = g.gest_resultado_id',
      'LEFT JOIN sv_cfg_estados_gestion e    ON e.estado_id = g.gest_estado_nuevo_id',
      'LEFT JOIN sv_crm_gestiones_firmas f   ON f.gf_gest_id = g.gest_id',
      'LEFT JOIN sv_crm_prospectos p         ON p.prosp_id = g.gest_prosp_id',
      'LEFT JOIN sv_crm_personas pe          ON pe.persona_id = p.prosp_persona_id',
      'LEFT JOIN sv_cfg_areas_negocio a      ON a.area_id = p.prosp_area_id'
    ]) expect(sql).toContain(join);
  });

  test('la próxima cita sale como texto desde MySQL', async () => {
    responder({ total: 1, filas: [FILA] });
    await reportes.gestionesDeAsesor(7, RANGO);
    expect(llamada(FILAS)[0]).toContain("DATE_FORMAT(g.gest_prox_fecha, '%Y-%m-%d') AS gest_prox_fecha");
  });

  test.each([[1, 20, 0], [2, 20, 20], [3, 50, 100]])('la página %i de %i salta %i filas', async (page, limit, offset) => {
    responder({ total: 500, filas: [] });
    await reportes.gestionesDeAsesor(7, { ...RANGO, page, limit });
    expect(llamada(FILAS)[1].replacements).toEqual(expect.objectContaining({ limit, offset }));
  });

  test('sin gestiones no pide la página', async () => {
    responder({ total: 0 });
    const r = await reportes.gestionesDeAsesor(7, RANGO);
    expect(llamada(FILAS)).toBeUndefined();
    expect(r).toEqual({ desde: '2026-12-01', hasta: '2026-12-10', total: 0, page: 1, limit: 20, hasMore: false, items: [] });
  });

  test.each([[45, 1, true], [45, 2, true], [45, 3, false], [40, 2, false], ['12', 1, false]])(
    'total %p, página %i: hasMore %s', async (total, page, hasMore) => {
      responder({ total, filas: [FILA] });
      const r = await reportes.gestionesDeAsesor(7, { ...RANGO, page });
      expect(r.hasMore).toBe(hasMore);
      expect(r.total).toBe(Number(total));
    });

  test('arma cada gestión con la forma de HistorialItem y el cliente', async () => {
    responder({ total: 1, filas: [FILA] });
    const r = await reportes.gestionesDeAsesor(7, RANGO);
    expect(r.items).toEqual([{
      gest_id: 501, gest_fecha_hora: FILA.gest_fecha_hora, gest_canal: 'llamada',
      gest_comentario: 'Pidió que la llamen el lunes', gest_duracion_seg: 95,
      gest_prox_fecha: '2026-12-14', gest_prox_hora: '09:00:00', gest_motivo_no_compra: null,
      resultado: { resultado_nombre: 'Interesado', resultado_es_positivo: true },
      estadoNuevo: { estado_nombre: 'Interesado', estado_color_hex: '#1A5C8A' },
      firma: null,
      cliente: { prosp_id: 12, nombre: 'Ana Ruiz', telefono: '3001234567', area_codigo: 'PRENEC' }
    }]);
  });

  test('sin resultado, sin estado y sin datos del cliente quedan en null; la firma trae quién firmó', async () => {
    responder({ total: 1, filas: [{
      ...FILA, resultado_nombre: null, resultado_es_positivo: null, estado_nombre: null, estado_color_hex: null,
      gf_nombre: 'Marta Gómez', persona_nombre: null, persona_apellido: null, persona_telefono_principal: '', area_codigo: null
    }] });
    const [g] = (await reportes.gestionesDeAsesor(7, RANGO)).items;
    expect(g.resultado).toBeNull();
    expect(g.estadoNuevo).toBeNull();
    expect(g.firma).toEqual({ gf_nombre: 'Marta Gómez' });
    expect(g.cliente).toEqual({ prosp_id: 12, nombre: null, telefono: null, area_codigo: null });
  });

  test.each([[0, false], ['0', false], ['1', true], [1, true]])('resultado_es_positivo %p es %s', async (valor, esperado) => {
    responder({ total: 1, filas: [{ ...FILA, resultado_es_positivo: valor }] });
    const [g] = (await reportes.gestionesDeAsesor(7, RANGO)).items;
    expect(g.resultado.resultado_es_positivo).toBe(esperado);
  });

  test('el nombre junta solo lo que hay', async () => {
    responder({ total: 1, filas: [{ ...FILA, persona_nombre: null, persona_apellido: 'Ruiz' }] });
    const [g] = (await reportes.gestionesDeAsesor(7, RANGO)).items;
    expect(g.cliente.nombre).toBe('Ruiz');
  });
});
