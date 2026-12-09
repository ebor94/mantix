/** Reportes de Prenecesidad (spec 2026-12-09): catálogo y clientes nuevos. Solo lee, con SQL directo. */
jest.mock('../src/sv/models', () => ({
  sequelize: { query: jest.fn() },
  SvArea: { findOne: jest.fn() }, SvGrupo: { findAll: jest.fn() }, SvEstado: { findAll: jest.fn() }
}));

const M = require('../src/sv/models');
const svc = require('../src/sv/services/reportesPrenec.service');

const CAT = { areaId: 1, descartadosIds: [6] };
const BASE = { grupos: null, desde: '2026-12-01', hasta: '2026-12-09', page: 1, limit: 50 };

// Cada consulta se reconoce por un pedazo de su SQL.
const TOTAL    = /^\s*SELECT COUNT\(\*\) AS total\s+FROM/;
const FILAS    = /LIMIT :limit OFFSET :offset/;
const ASESORES = /GROUP BY u\.usr_id/;
const CONTEOS  = /GROUP BY g\.gest_prosp_id/;
const ULTIMAS  = /WHERE g\.gest_id IN \(:ultimas\)/;

function responder({ total = 0, filas = [], asesores = [], conteos = [], ultimas = [] } = {}) {
  M.sequelize.query.mockImplementation(async (sql) => {
    if (CONTEOS.test(sql)) return conteos;
    if (ULTIMAS.test(sql)) return ultimas;
    if (ASESORES.test(sql)) return asesores;
    if (FILAS.test(sql)) return filas;
    if (TOTAL.test(sql)) return [{ total }];
    throw new Error(`consulta inesperada: ${sql}`);
  });
}
const llamada = (re) => M.sequelize.query.mock.calls.find(([sql]) => re.test(sql));
const sqlDe = (re) => llamada(re)?.[0];
const optsDe = (re) => llamada(re)?.[1];

beforeEach(() => {
  jest.resetAllMocks();
  responder();
});

describe('catalogo', () => {
  test('busca Prenecesidad y los estados DESCARTADO de sus grupos', async () => {
    M.SvArea.findOne.mockResolvedValue({ area_id: 1 });
    M.SvGrupo.findAll.mockResolvedValue([{ grupo_id: 1 }, { grupo_id: 11 }]);
    M.SvEstado.findAll.mockResolvedValue([{ estado_id: 6 }, { estado_id: 16 }]);
    await expect(svc.catalogo()).resolves.toEqual({ areaId: 1, descartadosIds: [6, 16] });
    expect(M.SvArea.findOne.mock.calls[0][0].where).toEqual({ area_codigo: 'PRENEC' });
    expect(M.SvGrupo.findAll.mock.calls[0][0].where).toEqual({ grupo_area_id: 1 });
    expect(M.SvEstado.findAll.mock.calls[0][0].where).toEqual({ estado_codigo: 'DESCARTADO', estado_grupo_id: [1, 11] });
  });

  test('un área sin grupos no tiene estados de descarte', async () => {
    M.SvArea.findOne.mockResolvedValue({ area_id: 1 });
    M.SvGrupo.findAll.mockResolvedValue([]);
    await expect(svc.catalogo()).resolves.toEqual({ areaId: 1, descartadosIds: [] });
    expect(M.SvEstado.findAll).not.toHaveBeenCalled();
  });

  test('sin el área lanza el error de configuración', async () => {
    M.SvArea.findOne.mockResolvedValue(null);
    await expect(svc.catalogo()).rejects.toThrow('Falta configurar el área Prenecesidad');
  });
});

describe('nuevos', () => {
  test('clientes activos de Prenecesidad creados en el rango, del más reciente al más antiguo', async () => {
    await svc.nuevos(CAT, BASE);
    const sql = sqlDe(FILAS);
    expect(sql).toContain('p.prosp_area_id = :areaId');
    expect(sql).toContain('p.prosp_activo = 1');
    expect(sql).toContain('p.prosp_created_at BETWEEN :inicio AND :fin');
    expect(sql).toContain('ORDER BY p.prosp_created_at DESC, p.prosp_id DESC');
    expect(sql).not.toContain('prosp_grupo_id');
    expect(optsDe(FILAS)).toEqual({
      type: 'SELECT',
      replacements: expect.objectContaining({
        areaId: 1, inicio: '2026-12-01 00:00:00', fin: '2026-12-09 23:59:59', limit: 50, offset: 0
      })
    });
  });

  test('con grupos, solo los de esos grupos en el total, las filas y el conteo por asesor', async () => {
    await svc.nuevos(CAT, { ...BASE, grupos: [1, 11] });
    for (const re of [TOTAL, FILAS, ASESORES]) expect(sqlDe(re)).toContain('p.prosp_grupo_id IN (:grupos)');
    expect(optsDe(FILAS).replacements.grupos).toEqual([1, 11]);
  });

  test('con una lista de grupos vacía responde vacío sin consultar', async () => {
    const r = await svc.nuevos(CAT, { ...BASE, grupos: [] });
    expect(r).toEqual({ desde: '2026-12-01', hasta: '2026-12-09', total: 0, page: 1, limit: 50, hasMore: false, asesores: [], items: [] });
    expect(M.sequelize.query).not.toHaveBeenCalled();
  });

  test.each([
    ['asesor', 'p.prosp_lista_id IS NULL'],
    ['lista', 'p.prosp_lista_id IS NOT NULL']
  ])('origen %s filtra con «%s» en el total, las filas y el conteo por asesor', async (origen, condicion) => {
    await svc.nuevos(CAT, { ...BASE, origen });
    for (const re of [TOTAL, FILAS, ASESORES]) expect(sqlDe(re)).toContain(condicion);
  });

  test('origen todos no filtra por lista', async () => {
    await svc.nuevos(CAT, { ...BASE, origen: 'todos' });
    for (const re of [TOTAL, FILAS, ASESORES]) expect(sqlDe(re)).not.toContain('prosp_lista_id IS');
  });

  test('el asesor filtra el total y las filas, pero no el conteo por asesor', async () => {
    await svc.nuevos(CAT, { ...BASE, asesorId: 8 });
    expect(sqlDe(TOTAL)).toContain('p.prosp_asesor_id = :asesorId');
    expect(sqlDe(FILAS)).toContain('p.prosp_asesor_id = :asesorId');
    expect(sqlDe(ASESORES)).not.toContain(':asesorId');
    expect(optsDe(FILAS).replacements.asesorId).toBe(8);
  });

  test.each([
    [1, 120, 0, true],
    [2, 120, 50, true],
    [3, 120, 100, false],
    [1, '7', 0, false]
  ])('página %i con total %s: offset %i y hasMore %s', async (page, total, offset, hasMore) => {
    responder({ total });
    const r = await svc.nuevos(CAT, { ...BASE, page });
    expect(optsDe(FILAS).replacements.offset).toBe(offset);
    expect(r).toEqual(expect.objectContaining({ total: Number(total), page, limit: 50, hasMore }));
  });

  test('arma cada fila con cliente, asesor, estado, origen y su última gestión', async () => {
    responder({
      total: 2,
      filas: [
        { prosp_id: 12, creado_en: '2026-12-09T15:00:00.000Z', prosp_lista_id: 4,
          persona_nombre: 'Ana', persona_apellido: 'Ruiz', persona_telefono_principal: '3001112233',
          usr_id: 8, usr_nombre: 'Carmen', usr_apellido: 'Contreras',
          estado_codigo: 'NUEVO', estado_nombre: 'Nuevo', estado_color_hex: '#3366FF', lista_nombre: 'Telemercadeo carmencontreras' },
        { prosp_id: 11, creado_en: '2026-12-08T13:00:00.000Z', prosp_lista_id: null,
          persona_nombre: 'Luis', persona_apellido: null, persona_telefono_principal: '3004445566',
          usr_id: null, usr_nombre: null, usr_apellido: null,
          estado_codigo: 'CONTACTADO', estado_nombre: 'Contactado', estado_color_hex: null, lista_nombre: null }
      ],
      conteos: [{ prosp_id: 12, total: '3', ultima_id: '90' }],
      ultimas: [{ gest_id: '90', gest_fecha_hora: '2026-12-09T16:00:00.000Z', gest_canal: 'llamada',
                  usr_nombre: 'Carmen', usr_apellido: 'Contreras', resultado_nombre: 'Interesado' }],
      asesores: [{ usr_id: 8, usr_nombre: 'Carmen', usr_apellido: 'Contreras', total: '2' }]
    });
    const r = await svc.nuevos(CAT, BASE);
    expect(r).toEqual({
      desde: '2026-12-01', hasta: '2026-12-09', total: 2, page: 1, limit: 50, hasMore: false,
      asesores: [{ usr_id: 8, nombre: 'Carmen Contreras', total: 2 }],
      items: [
        {
          prosp_id: 12, creado_en: '2026-12-09T15:00:00.000Z',
          cliente: { nombre: 'Ana Ruiz', telefono: '3001112233' },
          asesor: { usr_id: 8, nombre: 'Carmen Contreras' },
          estado: { codigo: 'NUEVO', nombre: 'Nuevo', color: '#3366FF' },
          origen: { tipo: 'lista', lista_nombre: 'Telemercadeo carmencontreras' },
          gestiones_total: 3,
          ultima_gestion: { fecha_hora: '2026-12-09T16:00:00.000Z', asesor_nombre: 'Carmen Contreras', resultado_nombre: 'Interesado', canal: 'llamada' }
        },
        {
          prosp_id: 11, creado_en: '2026-12-08T13:00:00.000Z',
          cliente: { nombre: 'Luis', telefono: '3004445566' },
          asesor: null,
          estado: { codigo: 'CONTACTADO', nombre: 'Contactado', color: null },
          origen: { tipo: 'asesor', lista_nombre: null },
          gestiones_total: 0,
          ultima_gestion: null
        }
      ]
    });
    expect(optsDe(CONTEOS).replacements).toEqual({ ids: [12, 11] });
    expect(optsDe(ULTIMAS).replacements).toEqual({ ultimas: [90] });
  });

  test('sin filas no consulta las gestiones', async () => {
    await svc.nuevos(CAT, BASE);
    expect(llamada(CONTEOS)).toBeUndefined();
    expect(llamada(ULTIMAS)).toBeUndefined();
  });

  test('si ningún cliente de la página tiene gestiones, no busca las últimas', async () => {
    responder({ total: 1, filas: [{ prosp_id: 5, prosp_lista_id: null }], conteos: [] });
    const r = await svc.nuevos(CAT, BASE);
    expect(llamada(ULTIMAS)).toBeUndefined();
    expect(r.items[0]).toEqual(expect.objectContaining({ gestiones_total: 0, ultima_gestion: null }));
  });
});
