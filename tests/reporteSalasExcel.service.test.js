/** Libro del reporte de salas de velación (spec 2026-12-10). */
const ExcelJS = require('exceljs');
const { escribir } = require('../src/sv/services/reporteSalasExcel.service');

const FILA = (extra = {}) => ({
  homenaje_sala_id: 5, ingreso: '2026-12-03 14:25:00', sede: { id: 2, nombre: 'Sede Norte' }, sala: 'Sala 3',
  ser_querido: 'Rosa Díaz', contrato: '500', destino_final: { tipo: 'Cremación', lugar: 'Crematorio Central' },
  gestion: 'con_visita', visitas: 2, asesores: ['Beto Paz', 'Ana Ruiz'],
  cliente: { prosp_id: 40, nombre: 'Cliente 40', ver_gestiones: true },
  ultimo_resultado: 'Interesado', estado: { nombre: 'Seguimiento', color: '#C9A227' },
  ventas: { cantidad: 2, total: 2450000 }, ...extra
});
const VACIA = FILA({
  homenaje_sala_id: 6, sede: null, sala: null, ser_querido: null, contrato: null, destino_final: null,
  gestion: 'sin_gestion', visitas: 0, asesores: [], cliente: null, ultimo_resultado: null, estado: null,
  ventas: { cantidad: 0, total: 0 }
});

async function hoja(buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  return wb.getWorksheet('Salas de velación');
}

describe('reporteSalasExcel.escribir', () => {
  test('título, resumen, encabezados con filtro en la fila 3 y una fila por servicio desde la 4', async () => {
    const ws = await hoja(await escribir({
      desde: '2026-12-01', hasta: '2026-12-10', erpError: null, generado: '2026-12-10 15:30:12',
      filas: [FILA(), VACIA]
    }));
    expect(ws.getCell('A1').value).toBe('Salas de velación — del 01/12/2026 al 10/12/2026');
    expect(ws.getCell('A2').value).toBe('2 servicios · generado 10/12/2026 15:30');
    expect(ws.getRow(3).values.slice(1)).toEqual([
      'Ingreso', 'Sede', 'Sala', 'Ser querido', 'Contrato', 'Destino final', 'Lugar del destino',
      'Gestión', 'Visitas', 'Asesor', 'Último resultado', 'Estado del cliente', 'Ventas', 'Valor ventas'
    ]);
    expect(ws.autoFilter).toBe('A3:N3');
    expect(ws.views[0]).toMatchObject({ state: 'frozen', ySplit: 3 });
    expect(ws.getRow(4).values.slice(1)).toEqual([
      '03/12/2026 14:25', 'Sede Norte', 'Sala 3', 'Rosa Díaz', '500', 'Cremación', 'Crematorio Central',
      'Con visita', 2, 'Beto Paz, Ana Ruiz', 'Interesado', 'Seguimiento', 2, 2450000
    ]);
    expect(ws.getCell('N4').numFmt).toBe('#,##0');
    expect(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N'].map((c) => ws.getCell(`${c}5`).value)).toEqual([
      '03/12/2026 14:25', null, null, null, null, null, null, 'Sin gestión', 0, null, null, null, 0, 0
    ]);
  });

  test('un servicio y sin datos del ERP: lo dice en la fila 2', async () => {
    const ws = await hoja(await escribir({
      desde: '2026-12-01', hasta: '2026-12-01', erpError: 'No se pudieron leer los datos del ERP.',
      generado: '2026-12-01 08:05:00', filas: [FILA({ gestion: 'atendido' })]
    }));
    expect(ws.getCell('A2').value).toBe('1 servicio · generado 01/12/2026 08:05 · sin destino final del ERP');
    expect(ws.getCell('H4').value).toBe('Atendido sin visita');
  });

  test('sin generado usa la hora actual de Colombia', async () => {
    const ws = await hoja(await escribir({ desde: '2026-12-01', hasta: '2026-12-01', filas: [] }));
    expect(ws.getCell('A2').value).toMatch(/^0 servicios · generado \d{2}\/\d{2}\/\d{4} \d{2}:\d{2}$/);
  });
});
