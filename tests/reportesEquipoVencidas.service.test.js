/** Clientes vencidos de un asesor para el panel del supervisor (spec 2026-12-23). SQL directo, solo lee. */
jest.mock('../src/sv/services/ventas.service', () => ({ metricasPorAsesor: jest.fn(), areaRegistraVentas: jest.fn() }));
jest.mock('../src/sv/models', () => ({ sequelize: { query: jest.fn() } }));
jest.mock('../src/sv/utils/fechas', () => ({ ...jest.requireActual('../src/sv/utils/fechas'), hoyISO: jest.fn() }));

const { QueryTypes } = require('sequelize');
const M = require('../src/sv/models');
const fechas = require('../src/sv/utils/fechas');
const reportes = require('../src/sv/services/reportes.service');

// La condición del número de Vencidas en reporteEquipo (paso 5).
const CONDICION = 'p.prosp_asesor_id = :asesorId AND p.prosp_grupo_id = :grupoId AND p.prosp_activo = 1'
  + ' AND p.prosp_prox_gestion_fecha < :hoy AND e.estado_es_final = 0';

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
  prosp_id: 12, prox_fecha: '2026-12-11', prox_hora: '09:00:00', dias_vencida: 12,
  estado_nombre: 'Interesado', estado_color_hex: '#1A5C8A',
  persona_nombre: 'Ana', persona_apellido: 'Ruiz', persona_telefono_principal: '3001234567', area_codigo: 'PRENEC',
  ug_id: 501, ug_fecha_hora: new Date('2026-12-10T15:20:00Z'), ug_canal: 'llamada', ug_comentario: 'No contestó',
  ug_resultado_nombre: 'No contesta', ug_resultado_es_positivo: 0,
  ug_estado_nombre: 'Seguimiento', ug_estado_color_hex: '#C8902A'
};

beforeEach(() => {
  jest.resetAllMocks();
  fechas.hoyISO.mockReturnValue('2026-12-23');
  responder();
});

describe('vencidasDeAsesor', () => {
  test('cuenta y pide la página con la misma condición del número del panel', async () => {
    responder({ total: 3, filas: [FILA] });
    await reportes.vencidasDeAsesor(7, 1, { page: 1, limit: 20 });
    for (const re of [TOTAL, FILAS]) {
      const [sql, opts] = llamada(re);
      expect(sql).toContain(CONDICION);
      expect(sql).toContain('JOIN sv_cfg_estados_gestion e ON e.estado_id = p.prosp_estado_id');
      expect(opts.replacements).toEqual(expect.objectContaining({ asesorId: 7, grupoId: 1, hoy: '2026-12-23' }));
      expect(opts.type).toBe(QueryTypes.SELECT);
    }
  });

  test('la más vencida primero: pagina por fecha y la respeta al juntar', async () => {
    responder({ total: 1, filas: [FILA] });
    await reportes.vencidasDeAsesor(7, 1);
    const sql = llamada(FILAS)[0];
    expect(sql).toContain('ORDER BY p.prosp_prox_gestion_fecha ASC, p.prosp_id ASC');
    expect(sql).toContain('ORDER BY v.prox_fecha ASC, v.prosp_id ASC');
  });

  test('la fecha sale como texto y los días se cuentan contra hoy', async () => {
    responder({ total: 1, filas: [FILA] });
    await reportes.vencidasDeAsesor(7, 1);
    const sql = llamada(FILAS)[0];
    expect(sql).toContain("DATE_FORMAT(p.prosp_prox_gestion_fecha, '%Y-%m-%d') AS prox_fecha");
    expect(sql).toContain('DATEDIFF(:hoy, p.prosp_prox_gestion_fecha) AS dias_vencida');
  });

  test('trae la persona, el área y la última gestión del cliente, la haya hecho quien sea', async () => {
    responder({ total: 1, filas: [FILA] });
    await reportes.vencidasDeAsesor(7, 1);
    // Los espacios de alineación del SQL no importan.
    const sql = llamada(FILAS)[0].replace(/\s+/g, ' ');
    for (const join of [
      'LEFT JOIN sv_crm_personas pe ON pe.persona_id = v.prosp_persona_id',
      'LEFT JOIN sv_cfg_areas_negocio a ON a.area_id = v.prosp_area_id',
      'LEFT JOIN sv_crm_gestiones ug ON ug.gest_id = (',
      'LEFT JOIN sv_cfg_resultados_gestion r ON r.resultado_id = ug.gest_resultado_id',
      'LEFT JOIN sv_cfg_estados_gestion ue ON ue.estado_id = ug.gest_estado_nuevo_id'
    ]) expect(sql).toContain(join);
    expect(sql).toContain('WHERE g2.gest_prosp_id = v.prosp_id');
    expect(sql).toContain('ORDER BY g2.gest_fecha_hora DESC, g2.gest_id DESC');
    expect(sql).not.toMatch(/g2\.gest_asesor_id/);
  });

  test.each([[1, 20, 0], [2, 20, 20], [3, 50, 100]])('la página %i de %i salta %i clientes', async (page, limit, offset) => {
    responder({ total: 500, filas: [] });
    await reportes.vencidasDeAsesor(7, 1, { page, limit });
    expect(llamada(FILAS)[1].replacements).toEqual(expect.objectContaining({ limit, offset }));
  });

  test('sin vencidas no pide la página', async () => {
    responder({ total: 0 });
    const r = await reportes.vencidasDeAsesor(7, 1);
    expect(llamada(FILAS)).toBeUndefined();
    expect(r).toEqual({ hoy: '2026-12-23', total: 0, page: 1, limit: 20, hasMore: false, items: [] });
  });

  test.each([[45, 1, true], [45, 2, true], [45, 3, false], [40, 2, false], ['12', 1, false]])(
    'total %p, página %i: hasMore %s', async (total, page, hasMore) => {
      responder({ total, filas: [FILA] });
      const r = await reportes.vencidasDeAsesor(7, 1, { page, limit: 20 });
      expect(r.hasMore).toBe(hasMore);
      expect(r.total).toBe(Number(total));
    });

  test('arma cada cliente con su estado, la fecha que debía, los días y la última gestión', async () => {
    responder({ total: 1, filas: [FILA] });
    const r = await reportes.vencidasDeAsesor(7, 1);
    expect(r.items).toEqual([{
      prosp_id: 12, nombre: 'Ana Ruiz', telefono: '3001234567', area_codigo: 'PRENEC',
      estado: { estado_nombre: 'Interesado', estado_color_hex: '#1A5C8A' },
      prox_fecha: '2026-12-11', prox_hora: '09:00:00', dias_vencida: 12,
      ultima_gestion: {
        gest_id: 501, gest_fecha_hora: FILA.ug_fecha_hora, gest_canal: 'llamada', gest_comentario: 'No contestó',
        resultado: { resultado_nombre: 'No contesta', resultado_es_positivo: false },
        estadoNuevo: { estado_nombre: 'Seguimiento', estado_color_hex: '#C8902A' }
      }
    }]);
  });

  test('un cliente sin gestiones, sin hora y sin datos de persona', async () => {
    responder({ total: 1, filas: [{
      ...FILA, prox_hora: null, persona_nombre: null, persona_apellido: null, persona_telefono_principal: '', area_codigo: null,
      ug_id: null, ug_fecha_hora: null, ug_canal: null, ug_comentario: null,
      ug_resultado_nombre: null, ug_resultado_es_positivo: null, ug_estado_nombre: null, ug_estado_color_hex: null
    }] });
    const [c] = (await reportes.vencidasDeAsesor(7, 1)).items;
    expect(c.prox_hora).toBeNull();
    expect(c.nombre).toBeNull();
    expect(c.telefono).toBeNull();
    expect(c.area_codigo).toBeNull();
    expect(c.ultima_gestion).toBeNull();
  });

  test('una última gestión sin resultado ni estado nuevo los deja en null', async () => {
    responder({ total: 1, filas: [{
      ...FILA, ug_resultado_nombre: null, ug_resultado_es_positivo: null, ug_estado_nombre: null, ug_estado_color_hex: null
    }] });
    const [c] = (await reportes.vencidasDeAsesor(7, 1)).items;
    expect(c.ultima_gestion.resultado).toBeNull();
    expect(c.ultima_gestion.estadoNuevo).toBeNull();
    expect(c.ultima_gestion.gest_id).toBe(501);
  });

  test.each([[0, false], ['0', false], ['1', true], [1, true]])('resultado_es_positivo %p es %s', async (valor, esperado) => {
    responder({ total: 1, filas: [{ ...FILA, ug_resultado_es_positivo: valor }] });
    const [c] = (await reportes.vencidasDeAsesor(7, 1)).items;
    expect(c.ultima_gestion.resultado.resultado_es_positivo).toBe(esperado);
  });

  test('los días y los ids llegan como número aunque MySQL los mande como texto', async () => {
    responder({ total: 1, filas: [{ ...FILA, prosp_id: '12', dias_vencida: '12', ug_id: '501' }] });
    const [c] = (await reportes.vencidasDeAsesor(7, 1)).items;
    expect(c.prosp_id).toBe(12);
    expect(c.dias_vencida).toBe(12);
    expect(c.ultima_gestion.gest_id).toBe(501);
  });
});
