/**
 * sv/services/reporteVentasExcel.service.js — libro del reporte de ventas de Prenecesidad
 * (spec 2026-12-11), con las hojas Resumen y Detalle. Recibe las ventas ya filtradas (con el
 * filtro de productos aplicado) y en el orden del detalle de la pantalla; arma el resumen con
 * las reglas de reporteVentasResumen. No toca la base de datos.
 */
const ExcelJS = require('exceljs');
const r = require('./reporteVentasResumen');

const FILA_ENCABEZADO = 4;
const PESOS = '#,##0';
const AHORA_BOGOTA = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'America/Bogota', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
});

// 'AAAA-MM-DD…' → 'DD/MM/AAAA'; 'AAAA-MM-DD HH:mm:ss' → 'DD/MM/AAAA HH:mm'.
function dia(iso) {
  const [a, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}/${a}`;
}
const fechaHora = (iso) => `${dia(iso)} ${iso.slice(11, 16)}`;
// 4100000 → '$4.100.000'.
const pesos = (n) => `$${Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`;
// 'AAAA-MM-DD' → ese día a medianoche UTC: ExcelJS lo guarda como fecha sin correrla de zona.
const fechaExcel = (iso) => new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))));

// Una celda vacía va como null.
const COLUMNAS_DETALLE = [
  { titulo: 'Fecha',             ancho: 12, valor: (v) => fechaExcel(v.fecha), formato: 'dd/mm/yyyy' },
  { titulo: 'Cliente',           ancho: 30, valor: (v) => v.cliente.nombre },
  { titulo: 'N.º de orden',      ancho: 14, valor: (v) => v.cliente.orden },
  { titulo: 'Asesor',            ancho: 24, valor: (v) => v.asesor.nombre },
  { titulo: 'Grupo',             ancho: 20, valor: (v) => v.grupo.nombre },
  { titulo: 'Fuente',            ancho: 20, valor: (v) => v.fuente?.nombre || null },
  { titulo: 'Punto',             ancho: 22, valor: (v) => v.punto?.nombre || null },
  { titulo: 'Canal',             ancho: 14, valor: (v) => (v.canal ? r.etiquetaCanal(v.canal) : null) },
  { titulo: 'Origen',            ancho: 20, valor: (v) => r.etiquetaOrigen(v.origen.tipo) || null },
  { titulo: 'Lista',             ancho: 24, valor: (v) => v.origen.lista_nombre },
  { titulo: 'Productos',         ancho: 40, valor: (v) => v.items.map((i) => `${i.producto} ×${i.cantidad}`).join(', ') },
  { titulo: 'Suma a la meta',    ancho: 16, valor: (v) => r.valoresDe(v.items).meta, formato: PESOS },
  { titulo: 'No suma a la meta', ancho: 18, valor: (v) => r.valoresDe(v.items).fuera_meta, formato: PESOS },
  { titulo: 'Total',             ancho: 16, valor: (v) => r.valoresDe(v.items).total, formato: PESOS }
];

const columnasResumen = (agruparPor) => [
  { titulo: r.TITULOS[agruparPor],                              ancho: 30, valor: (f) => f.nombre },
  { titulo: r.porProducto(agruparPor) ? 'Unidades' : 'Ventas',  ancho: 10, valor: (f) => f.cantidad },
  { titulo: 'Suma a la meta',                                   ancho: 16, valor: (f) => f.meta, formato: PESOS },
  { titulo: 'No suma a la meta',                                ancho: 18, valor: (f) => f.fuera_meta, formato: PESOS },
  { titulo: 'Total',                                            ancho: 16, valor: (f) => f.total, formato: PESOS },
  { titulo: '% del total',                                      ancho: 11, valor: (f) => f.porcentaje }
];

// Filas 1 a 3, iguales en las dos hojas.
function encabezar(ws, { desde, hasta, ventas, filtrosTexto, generado }) {
  const t = r.totales(ventas);
  ws.getCell('A1').value = `Ventas de Prenecesidad — del ${dia(desde)} al ${dia(hasta)}`;
  ws.getCell('A1').font = { bold: true, size: 14 };
  ws.getCell('A2').value = `${t.ventas} ${t.ventas === 1 ? 'venta' : 'ventas'} · Total ${pesos(t.total)} · generado ${fechaHora(generado)}`;
  ws.getCell('A3').value = `Filtros: ${filtrosTexto.length ? filtrosTexto.join(' · ') : 'ninguno'}`;
}

// Fila 4: títulos en negrita, anchos y filtro automático.
function titulos(ws, columnas) {
  columnas.forEach((c, i) => {
    const celda = ws.getCell(FILA_ENCABEZADO, i + 1);
    celda.value = c.titulo;
    celda.font = { bold: true };
    ws.getColumn(i + 1).width = c.ancho;
  });
  const ultima = ws.getColumn(columnas.length).letter;
  ws.autoFilter = `A${FILA_ENCABEZADO}:${ultima}${FILA_ENCABEZADO}`;
}

function escribirFila(ws, n, columnas, dato) {
  columnas.forEach((c, i) => {
    const celda = ws.getCell(n, i + 1);
    celda.value = c.valor(dato);
    if (c.formato) celda.numFmt = c.formato;
  });
}

const hoja = (wb, nombre) => wb.addWorksheet(nombre, { views: [{ state: 'frozen', ySplit: FILA_ENCABEZADO }] });

function hojaResumen(wb, datos) {
  const { ventas, agruparPor, orden } = datos;
  const ws = hoja(wb, 'Resumen');
  encabezar(ws, datos);
  const columnas = columnasResumen(agruparPor);
  titulos(ws, columnas);
  const filas = r.ordenarResumen(r.resumen(ventas, agruparPor), orden.columna, orden.sentido, agruparPor);
  filas.forEach((f, k) => escribirFila(ws, FILA_ENCABEZADO + 1 + k, columnas, f));
  // La fila Total va después de una fila vacía, para que el filtro automático no la mezcle con los grupos.
  const n = FILA_ENCABEZADO + filas.length + 2;
  escribirFila(ws, n, columnas, r.filaTotal(ventas, agruparPor));
  ws.getRow(n).font = { bold: true };
}

function hojaDetalle(wb, datos) {
  const ws = hoja(wb, 'Detalle');
  encabezar(ws, datos);
  titulos(ws, COLUMNAS_DETALLE);
  datos.ventas.forEach((v, k) => escribirFila(ws, FILA_ENCABEZADO + 1 + k, COLUMNAS_DETALLE, v));
}

/**
 * Libro con las hojas Resumen y Detalle. ventas: ya filtradas y en el orden del detalle.
 * orden: { columna, sentido } del resumen. filtrosTexto: textos para la fila 3.
 * generado: 'AAAA-MM-DD HH:mm:ss' de Colombia.
 */
async function escribir({
  desde, hasta, ventas, agruparPor, orden, filtrosTexto = [], generado = AHORA_BOGOTA.format(new Date())
}) {
  const wb = new ExcelJS.Workbook();
  const datos = { desde, hasta, ventas, agruparPor, orden, filtrosTexto, generado };
  hojaResumen(wb, datos);
  hojaDetalle(wb, datos);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

module.exports = { escribir };
