/** Reportes de Prenecesidad (spec 2026-12-09): clientes descartados en el rango, con motivo y observación. */
jest.mock('../src/sv/models', () => ({
  sequelize: { query: jest.fn() },
  SvArea: { findOne: jest.fn() }, SvGrupo: { findAll: jest.fn() }, SvEstado: { findAll: jest.fn() }
}));

const M = require('../src/sv/models');
const svc = require('../src/sv/services/reportesPrenec.service');
const { SIN_MOTIVO } = require('../src/sv/utils/motivosNoCompra');

const CAT = { areaId: 1, descartadosIds: [6] };
const BASE = { grupos: null, desde: '2026-12-01', hasta: '2026-12-09', page: 1, limit: 50 };

const TOTAL    = /^\s*SELECT COUNT\(\*\) AS total\s+FROM/;
const FILAS    = /LIMIT :limit OFFSET :offset/;
const ASESORES = /GROUP BY u\.usr_id/;
const MOTIVOS  = /GROUP BY g\.gest_motivo_no_compra/;

function responder({ total = 0, filas = [], asesores = [], motivos = [] } = {}) {
  M.sequelize.query.mockImplementation(async (sql) => {
    if (ASESORES.test(sql)) return asesores;
    if (MOTIVOS.test(sql)) return motivos;
    if (FILAS.test(sql)) return filas;
    if (TOTAL.test(sql)) return [{ total }];
    throw new Error(`consulta inesperada: ${sql}`);
  });
}
const llamada = (re) => M.sequelize.query.mock.calls.find(([sql]) => re.test(sql));
const sqlDe = (re) => llamada(re)?.[0];
const optsDe = (re) => llamada(re)?.[1];
const TODAS = [TOTAL, FILAS, ASESORES, MOTIVOS];

beforeEach(() => {
  jest.resetAllMocks();
  responder();
});

test('SIN_MOTIVO es el valor del filtro de descartados sin motivo', () => {
  expect(SIN_MOTIVO).toBe('SIN_MOTIVO');
});

test('clientes activos de Prenecesidad que hoy están en Descartado, con la fecha del descarte en el rango', async () => {
  await svc.descartados(CAT, BASE);
  for (const re of TODAS) {
    const sql = sqlDe(re);
    expect(sql).toContain('p.prosp_area_id = :areaId');
    expect(sql).toContain('p.prosp_activo = 1');
    expect(sql).toContain('p.prosp_estado_id IN (:descartados)');
    expect(sql).toContain('COALESCE(g.gest_fecha_hora, p.prosp_created_at) BETWEEN :inicio AND :fin');
    // La gestión del descarte es la última que lo pasó a Descartado.
    expect(sql).toContain('SELECT MAX(g2.gest_id) FROM sv_crm_gestiones g2');
    expect(sql).toContain('g2.gest_estado_nuevo_id IN (:descartados)');
  }
  expect(sqlDe(FILAS)).toContain('ORDER BY descartado_en DESC, p.prosp_id DESC');
  expect(sqlDe(FILAS)).toContain('LEFT JOIN sv_org_usuarios u  ON u.usr_id = COALESCE(g.gest_asesor_id, p.prosp_asesor_id)');
  expect(optsDe(FILAS)).toEqual({
    type: 'SELECT',
    replacements: expect.objectContaining({
      areaId: 1, descartados: [6], inicio: '2026-12-01 00:00:00', fin: '2026-12-09 23:59:59', limit: 50, offset: 0
    })
  });
});

test('con grupos, solo los de esos grupos', async () => {
  await svc.descartados(CAT, { ...BASE, grupos: [1] });
  for (const re of TODAS) expect(sqlDe(re)).toContain('p.prosp_grupo_id IN (:grupos)');
  expect(optsDe(FILAS).replacements.grupos).toEqual([1]);
});

test.each([
  ['sin estados de descarte', { ...CAT, descartadosIds: [] }, BASE],
  ['con una lista de grupos vacía', CAT, { ...BASE, grupos: [] }]
])('%s responde vacío sin consultar', async (_n, cat, filtros) => {
  const r = await svc.descartados(cat, filtros);
  expect(r).toEqual({ desde: '2026-12-01', hasta: '2026-12-09', total: 0, page: 1, limit: 50, hasMore: false, asesores: [], motivos: [], items: [] });
  expect(M.sequelize.query).not.toHaveBeenCalled();
});

test('un motivo filtra el total y las filas, pero no los conteos', async () => {
  await svc.descartados(CAT, { ...BASE, motivo: 'SITUACION_ECONOMICA' });
  expect(sqlDe(TOTAL)).toContain('g.gest_motivo_no_compra = :motivo');
  expect(sqlDe(FILAS)).toContain('g.gest_motivo_no_compra = :motivo');
  expect(sqlDe(ASESORES)).not.toContain(':motivo');
  expect(sqlDe(MOTIVOS)).not.toContain(':motivo');
  expect(optsDe(FILAS).replacements.motivo).toBe('SITUACION_ECONOMICA');
});

test('SIN_MOTIVO pide los que no tienen motivo', async () => {
  await svc.descartados(CAT, { ...BASE, motivo: SIN_MOTIVO });
  expect(sqlDe(TOTAL)).toContain('g.gest_motivo_no_compra IS NULL');
  expect(sqlDe(FILAS)).toContain('g.gest_motivo_no_compra IS NULL');
  expect(sqlDe(FILAS)).not.toContain(':motivo');
  expect(sqlDe(MOTIVOS)).not.toContain('IS NULL');
});

test('el asesor del descarte filtra el total y las filas, pero no los conteos', async () => {
  await svc.descartados(CAT, { ...BASE, asesorId: 8 });
  const condicion = 'COALESCE(g.gest_asesor_id, p.prosp_asesor_id) = :asesorId';
  expect(sqlDe(TOTAL)).toContain(condicion);
  expect(sqlDe(FILAS)).toContain(condicion);
  expect(sqlDe(ASESORES)).not.toContain(':asesorId');
  expect(sqlDe(MOTIVOS)).not.toContain(':asesorId');
  expect(optsDe(FILAS).replacements.asesorId).toBe(8);
});

test.each([[1, 51, 0, true], [2, 51, 50, false]])('página %i con total %i: offset %i y hasMore %s', async (page, total, offset, hasMore) => {
  responder({ total });
  const r = await svc.descartados(CAT, { ...BASE, page });
  expect(optsDe(FILAS).replacements.offset).toBe(offset);
  expect(r).toEqual(expect.objectContaining({ total, page, hasMore }));
});

test('arma cada fila y los conteos por asesor y por motivo', async () => {
  responder({
    total: '2',
    filas: [
      { prosp_id: 21, descartado_en: '2026-12-09T14:00:00.000Z', persona_nombre: 'Ana', persona_apellido: 'Ruiz',
        persona_telefono_principal: '3001112233', usr_id: 8, usr_nombre: 'Carmen', usr_apellido: 'Contreras',
        gest_id: '300', motivo: 'SITUACION_ECONOMICA', observacion: 'No le alcanza este mes' },
      { prosp_id: 20, descartado_en: '2026-12-02T17:00:00.000Z', persona_nombre: 'Luis', persona_apellido: null,
        persona_telefono_principal: null, usr_id: null, usr_nombre: null, usr_apellido: null,
        gest_id: null, motivo: null, observacion: null }
    ],
    asesores: [{ usr_id: '8', usr_nombre: 'Carmen', usr_apellido: 'Contreras', total: '1' }],
    motivos: [{ codigo: 'SITUACION_ECONOMICA', total: '1' }, { codigo: null, total: 1 }]
  });
  const r = await svc.descartados(CAT, BASE);
  expect(r).toEqual({
    desde: '2026-12-01', hasta: '2026-12-09', total: 2, page: 1, limit: 50, hasMore: false,
    asesores: [{ usr_id: 8, nombre: 'Carmen Contreras', total: 1 }],
    motivos: [{ codigo: 'SITUACION_ECONOMICA', total: 1 }, { codigo: null, total: 1 }],
    items: [
      { prosp_id: 21, descartado_en: '2026-12-09T14:00:00.000Z', cliente: { nombre: 'Ana Ruiz', telefono: '3001112233' },
        asesor: { usr_id: 8, nombre: 'Carmen Contreras' }, motivo: 'SITUACION_ECONOMICA', observacion: 'No le alcanza este mes', gest_id: 300 },
      { prosp_id: 20, descartado_en: '2026-12-02T17:00:00.000Z', cliente: { nombre: 'Luis', telefono: null },
        asesor: null, motivo: null, observacion: null, gest_id: null }
    ]
  });
});
