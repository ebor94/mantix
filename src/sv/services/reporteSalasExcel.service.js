/**
 * sv/services/reporteSalasExcel.service.js — libro del reporte de salas de velación
 * (spec 2026-12-10). Recibe las filas ya filtradas y ordenadas como en la pantalla; no toca
 * la base de datos. Las fechas van como texto, así no se corren de zona horaria.
 */
const ExcelJS = require('exceljs');

const HOJA = 'Salas de velación';
const FILA_ENCABEZADO = 3;
const ETIQUETA_GESTION = { con_visita: 'Con visita', atendido: 'Atendido sin visita', sin_gestion: 'Sin gestión' };
const AHORA_BOGOTA = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'America/Bogota', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
});

// 'AAAA-MM-DD…' → 'DD/MM/AAAA'; 'AAAA-MM-DD HH:mm:ss' → 'DD/MM/AAAA HH:mm'.
function dia(iso) {
  const [a, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}/${a}`;
}
const fechaHora = (iso) => (iso ? `${dia(iso)} ${iso.slice(11, 16)}` : null);

// Una celda vacía va como null.
const COLUMNAS = [
  { titulo: 'Ingreso',            ancho: 17, valor: (f) => fechaHora(f.ingreso) },
  { titulo: 'Sede',               ancho: 18, valor: (f) => f.sede?.nombre || null },
  { titulo: 'Sala',               ancho: 14, valor: (f) => f.sala || null },
  { titulo: 'Ser querido',        ancho: 30, valor: (f) => f.ser_querido || null },
  { titulo: 'Contrato',           ancho: 12, valor: (f) => f.contrato || null },
  { titulo: 'Destino final',      ancho: 14, valor: (f) => f.destino_final?.tipo || null },
  { titulo: 'Lugar del destino',  ancho: 28, valor: (f) => f.destino_final?.lugar || null },
  { titulo: 'Gestión',            ancho: 20, valor: (f) => ETIQUETA_GESTION[f.gestion] || null },
  { titulo: 'Visitas',            ancho: 9,  valor: (f) => f.visitas },
  { titulo: 'Asesor',             ancho: 30, valor: (f) => f.asesores.join(', ') || null },
  { titulo: 'Último resultado',   ancho: 22, valor: (f) => f.ultimo_resultado || null },
  { titulo: 'Estado del cliente', ancho: 18, valor: (f) => f.estado?.nombre || null },
  { titulo: 'Ventas',             ancho: 9,  valor: (f) => f.ventas.cantidad },
  { titulo: 'Valor ventas',       ancho: 16, valor: (f) => f.ventas.total, formato: '#,##0' }
];

/** Libro con las filas en el orden recibido. generado: 'AAAA-MM-DD HH:mm:ss' de Colombia. */
async function escribir({ desde, hasta, filas, erpError = null, generado = AHORA_BOGOTA.format(new Date()) }) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(HOJA, { views: [{ state: 'frozen', ySplit: FILA_ENCABEZADO }] });

  ws.getCell('A1').value = `Salas de velación — del ${dia(desde)} al ${dia(hasta)}`;
  ws.getCell('A1').font = { bold: true, size: 14 };
  const n = filas.length;
  ws.getCell('A2').value = `${n} ${n === 1 ? 'servicio' : 'servicios'} · generado ${fechaHora(generado)}`
    + (erpError ? ' · sin destino final del ERP' : '');

  COLUMNAS.forEach((c, i) => {
    const celda = ws.getCell(FILA_ENCABEZADO, i + 1);
    celda.value = c.titulo;
    celda.font = { bold: true };
    ws.getColumn(i + 1).width = c.ancho;
  });
  const ultima = ws.getColumn(COLUMNAS.length).letter;
  ws.autoFilter = `A${FILA_ENCABEZADO}:${ultima}${FILA_ENCABEZADO}`;

  filas.forEach((f, k) => {
    COLUMNAS.forEach((c, i) => {
      const celda = ws.getCell(FILA_ENCABEZADO + 1 + k, i + 1);
      celda.value = c.valor(f);
      if (c.formato) celda.numFmt = c.formato;
    });
  });
  return Buffer.from(await wb.xlsx.writeBuffer());
}

module.exports = { escribir };
