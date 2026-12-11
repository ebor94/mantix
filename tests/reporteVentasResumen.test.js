/**
 * Reglas del resumen del reporte de ventas (spec 2026-12-11). Son los mismos casos de
 * src/utils/__tests__/reporteVentas.spec.js de GenFlow: si cambia uno, cambia el otro.
 */
const r = require('../src/sv/services/reporteVentasResumen');

const ITEM = (prod_id, producto, categoria, cantidad, valor, suma_meta = true) => ({ prod_id, producto, categoria, cantidad, valor, suma_meta });
const V = (id, extra = {}) => ({
  venta_id: id, fecha: '2026-12-03',
  cliente: { prosp_id: 400 + id, nombre: `Cliente ${id}`, orden: `${id}00` },
  asesor: { id: 12, nombre: 'Ana Ruiz' }, grupo: { id: 1, nombre: 'Grupo Norte' },
  fuente: { id: 7, nombre: 'Referido' }, punto: { id: 2, nombre: 'Punto San José' },
  canal: 'llamada', origen: { tipo: 'asesor', lista_nombre: null },
  items: [ITEM(5, 'Lote', 'Lotes', 1, 1000000)], ...extra
});
// Tres ventas: 4.100.000 en total, de los que 200.000 son CYM y no suman a la meta.
const VENTAS = [
  V(1, { items: [ITEM(5, 'Lote', 'Lotes', 1, 1000000), ITEM(9, 'CYM básico', 'CYM', 2, 200000, false)] }),
  V(2, {
    fecha: '2026-11-20', fuente: null, punto: null, asesor: { id: 13, nombre: 'Beto Paz' }, canal: 'visita_sala',
    items: [ITEM(5, 'Lote', 'Lotes', 2, 2400000)]
  }),
  V(3, {
    fuente: { id: 8, nombre: 'Telemercadeo' }, origen: { tipo: 'lista', lista_nombre: 'Base noviembre' },
    items: [ITEM(11, 'Cofre', null, 1, 500000)]
  })
];
const fila = (clave, nombre, cantidad, meta, fuera_meta, total, porcentaje) => ({ clave, nombre, cantidad, meta, fuera_meta, total, porcentaje });
const nombres = (filas) => filas.map((f) => f.nombre);
const ids = (ventas) => ventas.map((v) => v.venta_id);

describe('valoresDe y totales', () => {
  test('separan lo que suma a la meta de lo que no', () => {
    expect(r.valoresDe(VENTAS[0].items)).toEqual({ meta: 1000000, fuera_meta: 200000, total: 1200000, unidades: 3 });
    expect(r.totales(VENTAS)).toEqual({ ventas: 3, unidades: 6, meta: 3900000, fuera_meta: 200000, total: 4100000 });
    expect(r.totales([])).toEqual({ ventas: 0, unidades: 0, meta: 0, fuera_meta: 0, total: 0 });
  });
});

describe('filtrarProductos', () => {
  test('sin filtro deja todo igual', () => {
    expect(r.filtrarProductos(VENTAS, { categoria: null, prod_id: null })).toEqual(VENTAS);
    expect(r.filtrarProductos(VENTAS)).toEqual(VENTAS);
  });

  test('por categoría deja las ventas con esa categoría y, de ellas, solo esos productos', () => {
    const cym = r.filtrarProductos(VENTAS, { categoria: 'CYM', prod_id: null });
    expect(ids(cym)).toEqual([1]);
    expect(cym[0].items).toEqual([ITEM(9, 'CYM básico', 'CYM', 2, 200000, false)]);
    expect(r.totales(cym)).toEqual({ ventas: 1, unidades: 2, meta: 0, fuera_meta: 200000, total: 200000 });
  });

  test('Sin categoría deja los productos sin categoría', () => {
    expect(ids(r.filtrarProductos(VENTAS, { categoria: r.SIN_DATO, prod_id: null }))).toEqual([3]);
  });

  test('por producto; con los dos filtros, el producto debe cumplir los dos', () => {
    const lote = r.filtrarProductos(VENTAS, { categoria: null, prod_id: 5 });
    expect(ids(lote)).toEqual([1, 2]);
    expect(r.totales(lote)).toEqual({ ventas: 2, unidades: 3, meta: 3400000, fuera_meta: 0, total: 3400000 });
    expect(r.filtrarProductos(VENTAS, { categoria: 'Lotes', prod_id: 9 })).toEqual([]);
  });

  test('no cambia las ventas que recibe', () => {
    r.filtrarProductos(VENTAS, { categoria: 'CYM', prod_id: null });
    expect(VENTAS[0].items).toHaveLength(2);
  });
});

describe('resumen', () => {
  test.each([
    ['fuente', [
      fila('7', 'Referido', 1, 1000000, 200000, 1200000, 29),
      fila('sin_dato', 'Sin fuente', 1, 2400000, 0, 2400000, 59),
      fila('8', 'Telemercadeo', 1, 500000, 0, 500000, 12)
    ]],
    ['asesor', [fila('12', 'Ana Ruiz', 2, 1500000, 200000, 1700000, 41), fila('13', 'Beto Paz', 1, 2400000, 0, 2400000, 59)]],
    ['grupo', [fila('1', 'Grupo Norte', 3, 3900000, 200000, 4100000, 100)]],
    ['punto', [fila('2', 'Punto San José', 2, 1500000, 200000, 1700000, 41), fila('sin_dato', 'Sin punto', 1, 2400000, 0, 2400000, 59)]],
    ['canal', [fila('llamada', 'Llamada', 2, 1500000, 200000, 1700000, 41), fila('visita_sala', 'Visita en sala', 1, 2400000, 0, 2400000, 59)]],
    ['origen', [fila('asesor', 'Creado por el asesor', 2, 3400000, 200000, 3600000, 88), fila('lista', 'De una lista', 1, 500000, 0, 500000, 12)]],
    ['mes', [fila('2026-12', 'diciembre 2026', 2, 1500000, 200000, 1700000, 41), fila('2026-11', 'noviembre 2026', 1, 2400000, 0, 2400000, 59)]],
    ['categoria', [
      fila('Lotes', 'Lotes', 3, 3400000, 0, 3400000, 83),
      fila('CYM', 'CYM', 2, 0, 200000, 200000, 5),
      fila('sin_dato', 'Sin categoría', 1, 500000, 0, 500000, 12)
    ]],
    ['producto', [
      fila('5', 'Lote', 3, 3400000, 0, 3400000, 83),
      fila('9', 'CYM básico', 2, 0, 200000, 200000, 5),
      fila('11', 'Cofre', 1, 500000, 0, 500000, 12)
    ]]
  ])('por %s, en el orden en que aparecen los grupos', (agruparPor, esperado) => {
    expect(r.resumen(VENTAS, agruparPor)).toEqual(esperado);
  });

  test('una venta sin canal cae en Sin canal', () => {
    expect(r.resumen([V(4, { canal: null })], 'canal')).toEqual([fila('sin_dato', 'Sin canal', 1, 1000000, 0, 1000000, 100)]);
  });

  test('porcentaje null si el total general es 0; sin ventas no hay filas', () => {
    expect(r.resumen([V(4, { items: [ITEM(5, 'Lote', 'Lotes', 1, 0)] })], 'fuente')).toEqual([fila('7', 'Referido', 1, 0, 0, 0, null)]);
    expect(r.resumen([], 'fuente')).toEqual([]);
  });
});

describe('filaTotal', () => {
  test('cuenta ventas, o unidades por categoría o producto; 100 o null', () => {
    expect(r.filaTotal(VENTAS, 'fuente')).toEqual({ clave: 'total', nombre: 'Total', cantidad: 3, meta: 3900000, fuera_meta: 200000, total: 4100000, porcentaje: 100 });
    expect(r.filaTotal(VENTAS, 'categoria').cantidad).toBe(6);
    expect(r.filaTotal(VENTAS, 'producto').cantidad).toBe(6);
    expect(r.filaTotal([], 'fuente')).toEqual({ clave: 'total', nombre: 'Total', cantidad: 0, meta: 0, fuera_meta: 0, total: 0, porcentaje: null });
  });
});

describe('ordenarResumen', () => {
  const porFuente = r.resumen(VENTAS, 'fuente');

  test.each([
    ['total', 'desc', ['Referido', 'Telemercadeo', 'Sin fuente']],
    ['total', 'asc', ['Telemercadeo', 'Referido', 'Sin fuente']],
    ['nombre', 'asc', ['Referido', 'Telemercadeo', 'Sin fuente']],
    ['nombre', 'desc', ['Telemercadeo', 'Referido', 'Sin fuente']],
    ['meta', 'desc', ['Referido', 'Telemercadeo', 'Sin fuente']],
    ['fuera_meta', 'desc', ['Referido', 'Telemercadeo', 'Sin fuente']],
    ['cantidad', 'asc', ['Referido', 'Telemercadeo', 'Sin fuente']]
  ])('por %s %s, con Sin fuente siempre al final', (columna, sentido, esperado) => {
    expect(nombres(r.ordenarResumen(porFuente, columna, sentido, 'fuente'))).toEqual(esperado);
  });

  test('por omisión va por total de mayor a menor y no cambia la lista recibida', () => {
    expect(nombres(r.ordenarResumen(porFuente))).toEqual(['Referido', 'Telemercadeo', 'Sin fuente']);
    expect(nombres(porFuente)).toEqual(['Referido', 'Sin fuente', 'Telemercadeo']);
  });

  test('los empates se rompen por nombre de la A a la Z, sin importar mayúsculas ni tildes', () => {
    const filas = [fila('2', 'Beto', 1, 5, 0, 5, 50), fila('1', 'álvaro', 1, 5, 0, 5, 50)];
    expect(nombres(r.ordenarResumen(filas, 'total', 'desc', 'asesor'))).toEqual(['álvaro', 'Beto']);
    expect(nombres(r.ordenarResumen(filas, 'total', 'asc', 'asesor'))).toEqual(['álvaro', 'Beto']);
  });

  test('por mes, el nombre se ordena por fecha', () => {
    const meses = r.resumen(VENTAS, 'mes');
    expect(nombres(r.ordenarResumen(meses, 'nombre', 'asc', 'mes'))).toEqual(['noviembre 2026', 'diciembre 2026']);
    expect(nombres(r.ordenarResumen(meses, 'nombre', 'desc', 'mes'))).toEqual(['diciembre 2026', 'noviembre 2026']);
  });
});

describe('etiquetas y constantes', () => {
  test('canal, origen y mes', () => {
    expect(['llamada', 'whatsapp', 'presencial', 'correo', 'visita_sala', 'fax'].map(r.etiquetaCanal))
      .toEqual(['Llamada', 'WhatsApp', 'Presencial', 'Correo', 'Visita en sala', 'fax']);
    expect([r.etiquetaOrigen('lista'), r.etiquetaOrigen('asesor')]).toEqual(['De una lista', 'Creado por el asesor']);
    expect(['2026-01', '2026-09-15', '2027-12'].map(r.nombreMes)).toEqual(['enero 2026', 'septiembre 2026', 'diciembre 2027']);
  });

  test('agrupaciones, columnas del resumen y títulos', () => {
    expect(r.AGRUPACIONES).toEqual(['fuente', 'asesor', 'grupo', 'punto', 'categoria', 'producto', 'canal', 'origen', 'mes']);
    expect(r.COLUMNAS_RESUMEN).toEqual(['nombre', 'cantidad', 'meta', 'fuera_meta', 'total']);
    expect(r.AGRUPACIONES.map((a) => r.TITULOS[a]))
      .toEqual(['Fuente', 'Asesor', 'Grupo', 'Punto', 'Categoría', 'Producto', 'Canal', 'Origen', 'Mes']);
    expect(r.AGRUPACIONES.filter(r.porProducto)).toEqual(['categoria', 'producto']);
  });
});
