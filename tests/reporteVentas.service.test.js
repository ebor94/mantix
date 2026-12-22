/** Ventas de Prenecesidad para el reporte de ventas (spec 2026-12-11). Solo lee, con SQL directo. */
jest.mock('../src/sv/models', () => ({ sequelize: { query: jest.fn() } }));

const { sequelize } = require('../src/sv/models');
const svc = require('../src/sv/services/reporteVentas.service');

const CAT = { areaId: 1, descartadosIds: [6] };
const RANGO = { desde: '2026-12-01', hasta: '2026-12-11', grupos: null };

// Cada consulta se reconoce por un pedazo de su SQL.
const VENTAS = /FROM sv_crm_ventas v\s/;
const ITEMS = /FROM sv_crm_ventas_items i\s/;

function responder({ ventas = [], items = [] } = {}) {
  sequelize.query.mockImplementation(async (sql) => {
    if (VENTAS.test(sql)) return ventas;
    if (ITEMS.test(sql)) return items;
    throw new Error(`consulta inesperada: ${sql}`);
  });
}
const llamada = (re) => sequelize.query.mock.calls.find(([sql]) => re.test(sql));

// Filas como las devuelve MySQL: los DECIMAL llegan como texto.
const FILA = (id, extra = {}) => ({
  venta_id: id, fecha: '2026-12-03', venta_asesor_id: 12,
  prosp_id: 400 + id, prosp_grupo_id: 1, prosp_lista_id: null, prosp_orden_servicio: ` ${id}00 `,
  persona_nombre: 'Cliente', persona_apellido: `${id}`,
  usr_nombre: 'Ana', usr_apellido: 'Ruiz', grupo_nombre: 'Grupo Norte',
  fuente_id: 7, fuente_nombre: 'Referido', punto_id: 2, punto_nombre: 'Punto San José',
  lista_nombre: null, gest_canal: 'llamada', ...extra
});
const ITEM = (ventaId, prodId, nombre, categoria, cantidad, precio) => ({
  vi_venta_id: ventaId, vi_prod_id: prodId, vi_cantidad: cantidad, vi_precio_unitario: precio,
  prod_nombre: nombre, prod_categoria: categoria
});

beforeEach(() => jest.resetAllMocks());

describe('reporteVentas.ventas', () => {
  test('arma cada venta con cliente, asesor, grupo, fuente, punto, canal, origen y productos', async () => {
    responder({
      ventas: [FILA(2), FILA(1, { prosp_lista_id: 30, lista_nombre: 'Base noviembre', gest_canal: 'visita_sala' })],
      items: [
        ITEM(1, 5, 'Lote', 'Lotes', 2, '1200000.00'),
        ITEM(2, 5, 'Lote', 'Lotes', 1, '1000000.00'),
        ITEM(2, 9, 'CYM básico', 'CYM', 2, '100000.00')
      ]
    });
    const comun = {
      asesor: { id: 12, nombre: 'Ana Ruiz' }, grupo: { id: 1, nombre: 'Grupo Norte' },
      fuente: { id: 7, nombre: 'Referido' }, punto: { id: 2, nombre: 'Punto San José' }
    };
    expect(await svc.ventas(CAT, RANGO)).toEqual({
      ventas: [
        {
          venta_id: 2, fecha: '2026-12-03', cliente: { prosp_id: 402, nombre: 'Cliente 2', orden: '200' }, ...comun,
          canal: 'llamada', origen: { tipo: 'asesor', lista_nombre: null },
          items: [
            { prod_id: 5, producto: 'Lote', categoria: 'Lotes', cantidad: 1, valor: 1000000, suma_meta: true },
            { prod_id: 9, producto: 'CYM básico', categoria: 'CYM', cantidad: 2, valor: 200000, suma_meta: false }
          ]
        },
        {
          venta_id: 1, fecha: '2026-12-03', cliente: { prosp_id: 401, nombre: 'Cliente 1', orden: '100' }, ...comun,
          canal: 'visita_sala', origen: { tipo: 'lista', lista_nombre: 'Base noviembre' },
          items: [{ prod_id: 5, producto: 'Lote', categoria: 'Lotes', cantidad: 2, valor: 2400000, suma_meta: true }]
        }
      ]
    });
    expect(sequelize.query).toHaveBeenCalledTimes(2);
    const [sql, opciones] = llamada(VENTAS);
    expect(sql).toMatch(/v\.venta_anulada = 0/);
    expect(sql).toMatch(/v\.venta_area_id = :areaId/);
    expect(sql).toMatch(/v\.venta_fecha BETWEEN :desde AND :hasta/);
    expect(sql).toMatch(/ORDER BY v\.venta_fecha DESC, v\.venta_id DESC/);
    expect(sql).not.toMatch(/prosp_grupo_id IN/);
    expect(opciones.replacements).toMatchObject({ areaId: 1, desde: '2026-12-01', hasta: '2026-12-11', tope: 3001 });
    expect(llamada(ITEMS)[1].replacements).toEqual({ ids: [2, 1] });
  });

  test('lo que falta va en null y los nombres vacíos se completan', async () => {
    responder({
      ventas: [FILA(3, {
        persona_nombre: null, persona_apellido: null, prosp_orden_servicio: '  ',
        usr_nombre: null, usr_apellido: null, grupo_nombre: null,
        fuente_id: null, fuente_nombre: null, punto_id: null, punto_nombre: null,
        prosp_lista_id: 31, lista_nombre: null, gest_canal: null
      })],
      items: [ITEM(3, 11, null, '   ', 1, '500000.00')]
    });
    const [v] = (await svc.ventas(CAT, RANGO)).ventas;
    expect(v).toEqual({
      venta_id: 3, fecha: '2026-12-03',
      cliente: { prosp_id: 403, nombre: null, orden: null },
      asesor: { id: 12, nombre: 'Sin nombre' }, grupo: { id: 1, nombre: 'Sin nombre' },
      fuente: null, punto: null, canal: null, origen: { tipo: 'lista', lista_nombre: null },
      items: [{ prod_id: 11, producto: 'Producto 11', categoria: null, cantidad: 1, valor: 500000, suma_meta: true }]
    });
  });

  test('suma_meta sigue la lista del presupuesto, sin importar tildes, mayúsculas ni espacios', async () => {
    responder({
      ventas: [FILA(1)],
      items: [
        ITEM(1, 1, 'A', 'CYM', 1, '1.00'), ITEM(1, 2, 'B', 'Póliza Integral', 1, '1.00'),
        ITEM(1, 3, 'C', '  poliza   INTEGRAL ', 1, '1.00'), ITEM(1, 4, 'D', 'Lotes', 1, '1.00'),
        ITEM(1, 5, 'E', null, 1, '1.00')
      ]
    });
    const [v] = (await svc.ventas(CAT, RANGO)).ventas;
    expect(v.items.map((i) => i.suma_meta)).toEqual([false, false, false, true, true]);
    expect(v.items.map((i) => i.categoria)).toEqual(['CYM', 'Póliza Integral', 'poliza   INTEGRAL', 'Lotes', null]);
  });

  test('con grupos trae solo clientes de esos grupos; con la lista vacía no consulta', async () => {
    responder();
    await svc.ventas(CAT, { ...RANGO, grupos: [1, 11] });
    const [sql, opciones] = llamada(VENTAS);
    expect(sql).toMatch(/p\.prosp_grupo_id IN \(:grupos\)/);
    expect(opciones.replacements.grupos).toEqual([1, 11]);
    sequelize.query.mockClear();
    expect(await svc.ventas(CAT, { ...RANGO, grupos: [] })).toEqual({ ventas: [] });
    expect(sequelize.query).not.toHaveBeenCalled();
  });

  test('sin ventas no busca productos', async () => {
    responder();
    expect(await svc.ventas(CAT, RANGO)).toEqual({ ventas: [] });
    expect(llamada(ITEMS)).toBeUndefined();
  });

  test('3000 ventas salen; con 3001 avisa sin buscar productos', async () => {
    expect(svc.TOPE_VENTAS).toBe(3000);
    responder({ ventas: Array.from({ length: 3000 }, (_, i) => FILA(i + 1)) });
    expect((await svc.ventas(CAT, RANGO)).ventas).toHaveLength(3000);
    sequelize.query.mockReset();
    responder({ ventas: Array.from({ length: 3001 }, (_, i) => FILA(i + 1)) });
    expect(await svc.ventas(CAT, RANGO)).toEqual({ demasiados: true });
    expect(llamada(ITEMS)).toBeUndefined();
  });
});

describe('reporteVentas.enOrden', () => {
  test('deja las ventas de los ids, en ese orden, y omite las que no están', () => {
    const lista = [{ venta_id: 1 }, { venta_id: 2 }, { venta_id: 3 }];
    expect(svc.enOrden(lista, [3, 99, '1'])).toEqual([{ venta_id: 3 }, { venta_id: 1 }]);
  });
});

describe('reporteVentas.ventas de un asesor (spec 2026-12-22)', () => {
  test('con asesorId trae solo las ventas que se le cuentan a ese asesor', async () => {
    responder({ ventas: [FILA(1)], items: [ITEM(1, 5, 'Lote', 'Lotes', 1, '1000000.00')] });
    const r = await svc.ventas(CAT, { ...RANGO, asesorId: 12 });
    const [sql, opciones] = llamada(VENTAS);
    expect(sql).toMatch(/v\.venta_asesor_id = :asesorId/);
    expect(sql).not.toMatch(/prosp_grupo_id IN/);
    expect(opciones.replacements).toMatchObject({ areaId: 1, desde: '2026-12-01', hasta: '2026-12-11', asesorId: 12 });
    expect(r.ventas.map((v) => v.venta_id)).toEqual([1]);
  });

  test('sin asesorId la consulta no filtra por asesor', async () => {
    responder();
    await svc.ventas(CAT, RANGO);
    expect(llamada(VENTAS)[0]).not.toMatch(/venta_asesor_id = :asesorId/);
  });
});
