/**
 * sv/services/reporteVentasResumen.js — reglas del reporte de ventas de Prenecesidad
 * (spec 2026-12-11) que usa el Excel: el filtro de productos, el resumen por agrupación, su
 * orden y los totales. Funciones puras, sin base de datos.
 * Son las mismas de src/utils/reporteVentas.js de GenFlow (la pantalla) y se prueban con los
 * mismos casos: si cambia una, cambia la otra.
 */
const SIN_DATO = 'sin_dato';
const AGRUPACIONES = ['fuente', 'asesor', 'grupo', 'punto', 'categoria', 'producto', 'canal', 'origen', 'mes'];
const COLUMNAS_RESUMEN = ['nombre', 'cantidad', 'meta', 'fuera_meta', 'total'];
const TITULOS = {
  fuente: 'Fuente', asesor: 'Asesor', grupo: 'Grupo', punto: 'Punto', categoria: 'Categoría',
  producto: 'Producto', canal: 'Canal', origen: 'Origen', mes: 'Mes'
};
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto',
  'septiembre', 'octubre', 'noviembre', 'diciembre'];
const CANALES = {
  llamada: 'Llamada', whatsapp: 'WhatsApp', presencial: 'Presencial', correo: 'Correo', visita_sala: 'Visita en sala'
};
const ORIGENES = { lista: 'De una lista', asesor: 'Creado por el asesor' };
const COLADOR = new Intl.Collator('es', { sensitivity: 'base', numeric: true });

/** Por categoría o producto una venta puede caer en varios grupos: se cuentan unidades. */
const porProducto = (agruparPor) => agruparPor === 'categoria' || agruparPor === 'producto';
/** Un canal que no está en la lista se muestra con su código. */
const etiquetaCanal = (canal) => CANALES[canal] || canal;
const etiquetaOrigen = (tipo) => ORIGENES[tipo] || '';
/** 'AAAA-MM' (o 'AAAA-MM-DD') → 'diciembre 2026'. */
const nombreMes = (clave) => `${MESES[Number(clave.slice(5, 7)) - 1]} ${clave.slice(0, 4)}`;

// [clave, nombre] del grupo de una venta o de un producto vendido. Las claves van en texto.
const DE_VENTA = {
  fuente: (v) => (v.fuente ? [String(v.fuente.id), v.fuente.nombre] : [SIN_DATO, 'Sin fuente']),
  asesor: (v) => [String(v.asesor.id), v.asesor.nombre],
  grupo: (v) => [String(v.grupo.id), v.grupo.nombre],
  punto: (v) => (v.punto ? [String(v.punto.id), v.punto.nombre] : [SIN_DATO, 'Sin punto']),
  canal: (v) => (v.canal ? [v.canal, etiquetaCanal(v.canal)] : [SIN_DATO, 'Sin canal']),
  origen: (v) => [v.origen.tipo, etiquetaOrigen(v.origen.tipo)],
  mes: (v) => [v.fecha.slice(0, 7), nombreMes(v.fecha)]
};
const DE_ITEM = {
  categoria: (i) => (i.categoria ? [i.categoria, i.categoria] : [SIN_DATO, 'Sin categoría']),
  producto: (i) => [String(i.prod_id), i.producto]
};

// categoria: null (sin filtro), SIN_DATO (sin categoría) o el texto. prod_id: null o el id.
function pasaItem(item, { categoria = null, prod_id: prodId = null } = {}) {
  if (categoria === SIN_DATO && item.categoria) return false;
  if (categoria !== null && categoria !== SIN_DATO && item.categoria !== categoria) return false;
  return prodId === null || item.prod_id === Number(prodId);
}

/** Copia de las ventas con solo los productos que pasan el filtro; las que quedan sin productos salen. */
function filtrarProductos(ventas, productos = {}) {
  return ventas
    .map((v) => ({ ...v, items: v.items.filter((i) => pasaItem(i, productos)) }))
    .filter((v) => v.items.length);
}

/** Suma de los productos: { meta, fuera_meta, total, unidades }. */
function valoresDe(items) {
  const r = { meta: 0, fuera_meta: 0, total: 0, unidades: 0 };
  for (const i of items) {
    if (i.suma_meta) r.meta += i.valor;
    else r.fuera_meta += i.valor;
    r.total += i.valor;
    r.unidades += i.cantidad;
  }
  return r;
}

/** Totales de las ventas: { ventas, unidades, meta, fuera_meta, total }. */
function totales(ventas) {
  const t = { ventas: ventas.length, unidades: 0, meta: 0, fuera_meta: 0, total: 0 };
  for (const v of ventas) {
    const x = valoresDe(v.items);
    t.unidades += x.unidades;
    t.meta += x.meta;
    t.fuera_meta += x.fuera_meta;
    t.total += x.total;
  }
  return t;
}

/**
 * Filas del resumen en el orden en que aparecen los grupos:
 * { clave, nombre, cantidad, meta, fuera_meta, total, porcentaje }.
 * cantidad: ventas distintas, o unidades si se agrupa por categoría o producto.
 * porcentaje: total del grupo sobre el total general, entero; null si el total general es 0.
 */
function resumen(ventas, agruparPor) {
  const grupos = new Map();
  const sumar = ([clave, nombre], items, ventaId) => {
    if (!grupos.has(clave)) {
      grupos.set(clave, { clave, nombre, ventas: new Set(), meta: 0, fuera_meta: 0, total: 0, unidades: 0 });
    }
    const g = grupos.get(clave);
    const x = valoresDe(items);
    g.ventas.add(ventaId);
    g.meta += x.meta;
    g.fuera_meta += x.fuera_meta;
    g.total += x.total;
    g.unidades += x.unidades;
  };
  for (const v of ventas) {
    if (porProducto(agruparPor)) v.items.forEach((i) => sumar(DE_ITEM[agruparPor](i), [i], v.venta_id));
    else sumar(DE_VENTA[agruparPor](v), v.items, v.venta_id);
  }
  const general = totales(ventas).total;
  return [...grupos.values()].map((g) => ({
    clave: g.clave,
    nombre: g.nombre,
    cantidad: porProducto(agruparPor) ? g.unidades : g.ventas.size,
    meta: g.meta,
    fuera_meta: g.fuera_meta,
    total: g.total,
    porcentaje: general ? Math.round((g.total / general) * 100) : null
  }));
}

/** Fila Total del resumen: ventas o unidades, las sumas y 100% (null si el total es 0). */
function filaTotal(ventas, agruparPor) {
  const t = totales(ventas);
  return {
    clave: 'total',
    nombre: 'Total',
    cantidad: porProducto(agruparPor) ? t.unidades : t.ventas,
    meta: t.meta,
    fuera_meta: t.fuera_meta,
    total: t.total,
    porcentaje: t.total ? 100 : null
  };
}

/**
 * Copia ordenada por columna ('nombre' | 'cantidad' | 'meta' | 'fuera_meta' | 'total') y sentido
 * ('asc' | 'desc'). Por mes, el nombre se compara por la clave AAAA-MM. Sin dato va siempre al
 * final; los empates se rompen por nombre, de la A a la Z.
 */
function ordenarResumen(filas, columna = 'total', sentido = 'desc', agruparPor = 'fuente') {
  const signo = sentido === 'asc' ? 1 : -1;
  const porNombre = agruparPor === 'mes'
    ? (a, b) => (a.clave < b.clave ? -1 : a.clave > b.clave ? 1 : 0)
    : (a, b) => COLADOR.compare(a.nombre, b.nombre);
  const comparar = columna === 'nombre' ? porNombre : (a, b) => a[columna] - b[columna];
  return [...filas].sort((a, b) => {
    const sa = a.clave === SIN_DATO;
    const sb = b.clave === SIN_DATO;
    if (sa !== sb) return sa ? 1 : -1;
    return signo * comparar(a, b) || porNombre(a, b);
  });
}

module.exports = {
  SIN_DATO, AGRUPACIONES, COLUMNAS_RESUMEN, TITULOS,
  porProducto, etiquetaCanal, etiquetaOrigen, nombreMes,
  filtrarProductos, valoresDe, totales, resumen, filaTotal, ordenarResumen
};
