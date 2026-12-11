/** Libro del reporte de ventas de Prenecesidad (spec 2026-12-11): hojas Resumen y Detalle. */
const ExcelJS = require('exceljs');
const { escribir } = require('../src/sv/services/reporteVentasExcel.service');

const ITEM = (prod_id, producto, categoria, cantidad, valor, suma_meta = true) => ({ prod_id, producto, categoria, cantidad, valor, suma_meta });
const V = (id, extra = {}) => ({
  venta_id: id, fecha: '2026-12-03',
  cliente: { prosp_id: 400 + id, nombre: `Cliente ${id}`, orden: `${id}00` },
  asesor: { id: 12, nombre: 'Ana Ruiz' }, grupo: { id: 1, nombre: 'Grupo Norte' },
  fuente: { id: 7, nombre: 'Referido' }, punto: { id: 2, nombre: 'Punto San José' },
  canal: 'llamada', origen: { tipo: 'asesor', lista_nombre: null },
  items: [ITEM(5, 'Lote', 'Lotes', 1, 1000000)], ...extra
});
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

async function libro(buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  return wb;
}
// Valores de las celdas A..(n) de una fila; una celda vacía da null.
const fila = (ws, n, columnas) => Array.from({ length: columnas }, (_, i) => ws.getCell(n, i + 1).value ?? null);
const dia = (a, m, d) => new Date(Date.UTC(a, m - 1, d));

describe('reporteVentasExcel.escribir', () => {
  test('Resumen: encabezado, grupos en el orden pedido y la fila Total después de una vacía', async () => {
    const wb = await libro(await escribir({
      desde: '2026-11-01', hasta: '2026-12-11', ventas: VENTAS, agruparPor: 'fuente',
      orden: { columna: 'total', sentido: 'desc' }, filtrosTexto: ['Canal: Llamada', 'Origen: De una lista'],
      generado: '2026-12-11 09:30:12'
    }));
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Resumen', 'Detalle']);
    const ws = wb.getWorksheet('Resumen');
    expect(ws.getCell('A1').value).toBe('Ventas de Prenecesidad — del 01/11/2026 al 11/12/2026');
    expect(ws.getCell('A2').value).toBe('3 ventas · Total $4.100.000 · generado 11/12/2026 09:30');
    expect(ws.getCell('A3').value).toBe('Filtros: Canal: Llamada · Origen: De una lista');
    expect(fila(ws, 4, 6)).toEqual(['Fuente', 'Ventas', 'Suma a la meta', 'No suma a la meta', 'Total', '% del total']);
    expect(ws.autoFilter).toBe('A4:F4');
    expect(ws.views[0]).toMatchObject({ state: 'frozen', ySplit: 4 });
    expect(fila(ws, 5, 6)).toEqual(['Referido', 1, 1000000, 200000, 1200000, 29]);
    expect(fila(ws, 6, 6)).toEqual(['Telemercadeo', 1, 500000, 0, 500000, 12]);
    expect(fila(ws, 7, 6)).toEqual(['Sin fuente', 1, 2400000, 0, 2400000, 59]);
    expect(fila(ws, 8, 6)).toEqual([null, null, null, null, null, null]);
    expect(fila(ws, 9, 6)).toEqual(['Total', 3, 3900000, 200000, 4100000, 100]);
    expect(ws.getCell('A9').font.bold).toBe(true);
    expect(['C5', 'D5', 'E5', 'E9'].map((c) => ws.getCell(c).numFmt)).toEqual(['#,##0', '#,##0', '#,##0', '#,##0']);
  });

  test('Detalle: una fila por venta en el orden recibido, con fecha de Excel y pesos', async () => {
    const wb = await libro(await escribir({
      desde: '2026-11-01', hasta: '2026-12-11', ventas: VENTAS, agruparPor: 'fuente',
      orden: { columna: 'total', sentido: 'desc' }, filtrosTexto: [], generado: '2026-12-11 09:30:12'
    }));
    const ws = wb.getWorksheet('Detalle');
    expect(ws.getCell('A1').value).toBe('Ventas de Prenecesidad — del 01/11/2026 al 11/12/2026');
    expect(ws.getCell('A2').value).toBe('3 ventas · Total $4.100.000 · generado 11/12/2026 09:30');
    expect(ws.getCell('A3').value).toBe('Filtros: ninguno');
    expect(fila(ws, 4, 14)).toEqual([
      'Fecha', 'Cliente', 'N.º de orden', 'Asesor', 'Grupo', 'Fuente', 'Punto', 'Canal', 'Origen', 'Lista',
      'Productos', 'Suma a la meta', 'No suma a la meta', 'Total'
    ]);
    expect(ws.autoFilter).toBe('A4:N4');
    expect(ws.views[0]).toMatchObject({ state: 'frozen', ySplit: 4 });
    expect(fila(ws, 5, 14)).toEqual([
      dia(2026, 12, 3), 'Cliente 1', '100', 'Ana Ruiz', 'Grupo Norte', 'Referido', 'Punto San José', 'Llamada',
      'Creado por el asesor', null, 'Lote ×1, CYM básico ×2', 1000000, 200000, 1200000
    ]);
    expect(fila(ws, 6, 14)).toEqual([
      dia(2026, 11, 20), 'Cliente 2', '200', 'Beto Paz', 'Grupo Norte', null, null, 'Visita en sala',
      'Creado por el asesor', null, 'Lote ×2', 2400000, 0, 2400000
    ]);
    expect(fila(ws, 7, 14)).toEqual([
      dia(2026, 12, 3), 'Cliente 3', '300', 'Ana Ruiz', 'Grupo Norte', 'Telemercadeo', 'Punto San José', 'Llamada',
      'De una lista', 'Base noviembre', 'Cofre ×1', 500000, 0, 500000
    ]);
    expect(ws.getCell('A5').numFmt).toBe('dd/mm/yyyy');
    expect(['L5', 'M5', 'N5'].map((c) => ws.getCell(c).numFmt)).toEqual(['#,##0', '#,##0', '#,##0']);
  });

  test('por categoría cuenta unidades y respeta el orden por nombre; una venta en singular', async () => {
    const wb = await libro(await escribir({
      desde: '2026-12-03', hasta: '2026-12-03', ventas: [VENTAS[0]], agruparPor: 'categoria',
      orden: { columna: 'nombre', sentido: 'asc' }, filtrosTexto: [], generado: '2026-12-03 08:05:00'
    }));
    const ws = wb.getWorksheet('Resumen');
    expect(ws.getCell('A1').value).toBe('Ventas de Prenecesidad — del 03/12/2026 al 03/12/2026');
    expect(ws.getCell('A2').value).toBe('1 venta · Total $1.200.000 · generado 03/12/2026 08:05');
    expect(fila(ws, 4, 2)).toEqual(['Categoría', 'Unidades']);
    expect(fila(ws, 5, 6)).toEqual(['CYM', 2, 0, 200000, 200000, 17]);
    expect(fila(ws, 6, 6)).toEqual(['Lotes', 1, 1000000, 0, 1000000, 83]);
    expect(fila(ws, 8, 6)).toEqual(['Total', 3, 1000000, 200000, 1200000, 100]);
  });

  test('sin ventas y sin generado: hora actual de Colombia y Total sin porcentaje', async () => {
    const wb = await libro(await escribir({
      desde: '2026-12-01', hasta: '2026-12-01', ventas: [], agruparPor: 'fuente', orden: { columna: 'total', sentido: 'desc' }
    }));
    const ws = wb.getWorksheet('Resumen');
    expect(ws.getCell('A2').value).toMatch(/^0 ventas · Total \$0 · generado \d{2}\/\d{2}\/\d{4} \d{2}:\d{2}$/);
    expect(ws.getCell('A3').value).toBe('Filtros: ninguno');
    expect(fila(ws, 6, 6)).toEqual(['Total', 0, 0, 0, 0, null]);
  });
});
