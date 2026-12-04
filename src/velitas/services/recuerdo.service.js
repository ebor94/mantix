// La foto tal como se verá en la pantalla del evento: dentro del marco, con «En memoria de» y el nombre.
// Es la imagen que lleva el correo de recordatorio. Replica con Sharp lo que hace el frontend
// (dia-velitas: src/lib/encuadre.js y src/componentes/FotoEnHueco.vue); si uno cambia, cambiar el otro.
const path = require('path');
const sharp = require('sharp');
const fontkit = require('fontkit');

const RECURSOS = path.join(__dirname, '..', 'recursos');
const MARCO = path.join(RECURSOS, 'marco.webp');
// El texto se dibuja como contornos (fontkit → trazos SVG): no depende de las fuentes ni de la
// configuración de Fontconfig del servidor, que con los binarios de Sharp no encuentra fuentes propias.
const FUENTES = {
  600: fontkit.openSync(path.join(RECURSOS, 'quicksand-600.ttf')),
  700: fontkit.openSync(path.join(RECURSOS, 'quicksand-700.ttf')),
};

const LIENZO = { ancho: 2000, alto: 1125 };
// Unos píxeles más grande que el hueco transparente del marco, para que su borde tape la foto sin rendijas.
const HUECO = { x: 948, y: 204, ancho: 640, alto: 648 };
const PROPORCION_HUECO = HUECO.ancho / HUECO.alto;
const RECORTE_MAXIMO = 0.4;
// Ancho del correo: suficiente para verse nítida en un celular sin que pese demasiado.
const ANCHO_SALIDA = 1200;

const cq = (v) => (v * HUECO.ancho) / 100; // unidades cqw del hueco, como en el CSS

/** 'cubrir' llena el hueco recortando; 'contener' la muestra completa sobre su difuminado. */
function modoEncuadre(ancho, alto) {
  if (!ancho || !alto) return 'cubrir';
  const r = ancho / alto;
  const recorte = r > PROPORCION_HUECO ? 1 - PROPORCION_HUECO / r : 1 - r / PROPORCION_HUECO;
  return recorte <= RECORTE_MAXIMO ? 'cubrir' : 'contener';
}

/** Tamaño y posición (px, relativos al hueco) de la foto, para cualquiera de los tres modos. */
function geometria(ancho, alto, encuadre) {
  const W = HUECO.ancho;
  const H = HUECO.alto;
  if (encuadre) {
    const r = ancho / alto;
    const base = r > PROPORCION_HUECO ? { w: r / PROPORCION_HUECO, h: 1 } : { w: 1, h: PROPORCION_HUECO / r };
    const w = base.w * encuadre.zoom * W;
    const h = base.h * encuadre.zoom * H;
    return { w, h, left: W / 2 - (encuadre.x / 100) * w, top: H / 2 - (encuadre.y / 100) * h };
  }
  const cubrir = modoEncuadre(ancho, alto) === 'cubrir';
  const escala = cubrir ? Math.max(W / ancho, H / alto) : Math.min(W / ancho, H / alto);
  const w = ancho * escala;
  const h = alto * escala;
  // object-position: 50% 28% (cubrir) y 50% 30% (contener)
  return { w, h, left: (W - w) * 0.5, top: (H - h) * (cubrir ? 0.28 : 0.3) };
}

/** Recorta la foto escalada a la parte que cae dentro del hueco (Sharp no compone fuera del lienzo). */
async function fotoVisible(jpg, g) {
  const w = Math.max(1, Math.round(g.w));
  const h = Math.max(1, Math.round(g.h));
  const left = Math.round(g.left);
  const top = Math.round(g.top);
  const x0 = Math.max(0, left);
  const y0 = Math.max(0, top);
  const x1 = Math.min(HUECO.ancho, left + w);
  const y1 = Math.min(HUECO.alto, top + h);
  if (x1 <= x0 || y1 <= y0) return null;
  const escalada = await sharp(jpg).resize(w, h, { fit: 'fill' }).toBuffer();
  const input = await sharp(escalada).extract({ left: x0 - left, top: y0 - top, width: x1 - x0, height: y1 - y0 }).toBuffer();
  return { input, left: x0, top: y0 };
}

/** Ancho en px de un texto, con espaciado extra entre letras (en px). */
function medir(fuente, texto, tamano, espaciado) {
  const run = fuente.layout(texto);
  return (run.advanceWidth * tamano) / fuente.unitsPerEm + espaciado * Math.max(0, run.glyphs.length - 1);
}

/** Parte el texto en líneas que quepan en `ancho` (por palabras; una palabra larga se corta). */
function partirLineas(fuente, texto, tamano, espaciado, ancho) {
  const lineas = [];
  let actual = '';
  for (const palabra of texto.split(' ')) {
    const prueba = actual ? `${actual} ${palabra}` : palabra;
    if (medir(fuente, prueba, tamano, espaciado) <= ancho) { actual = prueba; continue; }
    if (actual) lineas.push(actual);
    actual = palabra;
    while (medir(fuente, actual, tamano, espaciado) > ancho && actual.length > 1) {
      let corte = actual.length - 1;
      while (corte > 1 && medir(fuente, actual.slice(0, corte), tamano, espaciado) > ancho) corte--;
      lineas.push(actual.slice(0, corte));
      actual = actual.slice(corte);
    }
  }
  if (actual) lineas.push(actual);
  return lineas;
}

/** Trazos SVG de un bloque de texto centrado en `centroX`, desde `arriba`. Devuelve { svg, alto }. */
function bloqueTexto(texto, { peso, tamano, interlineado, espaciado = 0, ancho, centroX, arriba }) {
  const fuente = FUENTES[peso];
  const escala = tamano / fuente.unitsPerEm;
  const alturaLinea = tamano * interlineado;
  // Igual que CSS: el sobrante del interlineado se reparte arriba y abajo de la línea.
  const ascenso = fuente.ascent * escala + (alturaLinea - (fuente.ascent - fuente.descent) * escala) / 2;
  const trazos = partirLineas(fuente, texto, tamano, espaciado, ancho).map((linea, i) => {
    const run = fuente.layout(linea);
    let x = centroX - medir(fuente, linea, tamano, espaciado) / 2;
    const base = arriba + i * alturaLinea + ascenso;
    return run.glyphs.map((glifo, j) => {
      const d = glifo.path.toSVG();
      const trazo = d ? `<path transform="translate(${x.toFixed(2)} ${base.toFixed(2)}) scale(${escala} ${-escala})" d="${d}"/>` : '';
      x += run.positions[j].xAdvance * escala + espaciado;
      return trazo;
    }).join('');
  });
  return { svg: trazos.join(''), alto: trazos.length * alturaLinea };
}

/** Pie con «En memoria de» y el nombre, más la sombra interior y la viñeta del hueco (FotoEnHueco.vue). */
function pie(nombre) {
  const W = HUECO.ancho;
  const H = HUECO.alto;
  const ancho = W - 2 * cq(8);
  const centroX = W / 2;
  const tamMemoria = cq(4.2);
  const tamNombre = cq(7.2);

  // Se mide primero el nombre para apilar todo desde abajo, como el grid del CSS.
  const medidaNombre = bloqueTexto(nombre, { peso: 700, tamano: tamNombre, interlineado: 1.15, ancho, centroX, arriba: 0 });
  const yNombre = H - cq(3.5) - medidaNombre.alto;
  const nombreSvg = bloqueTexto(nombre, { peso: 700, tamano: tamNombre, interlineado: 1.15, ancho, centroX, arriba: yNombre });
  const altoMemoria = tamMemoria * 1.25;
  const yMemoria = yNombre - cq(1) - altoMemoria;
  const memoriaSvg = bloqueTexto('EN MEMORIA DE', {
    peso: 600, tamano: tamMemoria, interlineado: 1.25, espaciado: tamMemoria * 0.08, ancho, centroX, arriba: yMemoria,
  });
  const yDegradado = Math.max(0, yMemoria - cq(18));
  const sombra = cq(6);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
    <defs>
      <radialGradient id="v" cx="50%" cy="40%" r="75%"><stop offset="60%" stop-color="rgb(40,20,0)" stop-opacity="0"/><stop offset="100%" stop-color="rgb(40,20,0)" stop-opacity="0.25"/></radialGradient>
      <linearGradient id="p" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="rgb(20,8,4)" stop-opacity="0.85"/><stop offset="0.55" stop-color="rgb(20,8,4)" stop-opacity="0.45"/><stop offset="1" stop-color="rgb(20,8,4)" stop-opacity="0"/></linearGradient>
      <filter id="s" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="${sombra / 2}"/></filter>
      <filter id="t" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="3"/></filter>
    </defs>
    <rect width="${W}" height="${H}" fill="url(#v)"/>
    <rect x="${-sombra}" y="${-sombra}" width="${W + 2 * sombra}" height="${H + 2 * sombra}" fill="none" stroke="black" stroke-opacity="0.55" stroke-width="${sombra * 2}" filter="url(#s)"/>
    <rect y="${yDegradado}" width="${W}" height="${H - yDegradado}" fill="url(#p)"/>
    <g transform="translate(0 1)" fill="black" fill-opacity="0.7" filter="url(#t)">${memoriaSvg.svg}${nombreSvg.svg}</g>
    <g fill="#f3d37a">${memoriaSvg.svg}</g>
    <g fill="#fff7dc">${nombreSvg.svg}</g>
  </svg>`;
}

/**
 * JPG con la foto en el marco. `jpg` es la foto ya normalizada (fotos.service), `ancho`/`alto` sus medidas
 * y `encuadre` el ajuste manual del panel o null (automático, como queda recién enviada).
 */
async function componerRecuerdo({ jpg, ancho, alto, nombre, encuadre = null }) {
  const W = HUECO.ancho;
  const H = HUECO.alto;
  const fondo = await sharp(jpg)
    .resize(Math.round(W * 1.16), Math.round(H * 1.16), { fit: 'cover' })
    .extract({ left: Math.round(W * 0.08), top: Math.round(H * 0.08), width: W, height: H })
    .blur(22).modulate({ brightness: 0.55, saturation: 1.1 })
    .toBuffer();
  const foto = await fotoVisible(jpg, geometria(ancho, alto, encuadre));
  const capas = [...(foto ? [foto] : []), ...(nombre ? [{ input: Buffer.from(pie(nombre)), left: 0, top: 0 }] : [])];
  const hueco = await sharp(fondo).composite(capas).toBuffer();

  const lienzo = await sharp({ create: { width: LIENZO.ancho, height: LIENZO.alto, channels: 3, background: '#0b0604' } })
    .composite([{ input: hueco, left: HUECO.x, top: HUECO.y }, { input: MARCO, left: 0, top: 0 }])
    .png().toBuffer();
  return sharp(lienzo).resize(ANCHO_SALIDA).jpeg({ quality: 84, mozjpeg: true }).toBuffer();
}

module.exports = { componerRecuerdo, modoEncuadre, geometria, HUECO, ANCHO_SALIDA };
