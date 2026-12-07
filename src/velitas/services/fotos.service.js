// Normaliza y guarda las fotos de los seres queridos. Toda imagen se reprocesa con Sharp: orientación,
// tamaño, sin metadatos (EXIF/GPS) y siempre JPG. Las fotos viven fuera de uploads/ (que es público).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const sharp = require('sharp');
const loggerMantix = require('../../utils/logger');
const VelitasError = require('../utils/VelitasError');
const { crearConvertidorHeic } = require('./convertidorHeic');

const LADO_MAXIMO = 2000;
// Las fotos de 48 MP del iPhone deben pasar; por encima de esto ni se decodifican.
const MAX_PIXELES = 50_000_000;
const FORMATOS = ['jpeg', 'png', 'webp'];
const MARCAS_HEIC = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1']);
const NOMBRE_VALIDO = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$/;
const MENSAJE_FOTO = 'No pudimos leer esta foto. Intenta con otra, en formato JPG o PNG.';
const MENSAJE_FOTO_GRANDE = 'Esta foto es demasiado grande. Elige una de menor resolución.';

/** HEIC/HEIF por contenido: caja `ftyp` con una marca de la familia HEIF. */
function esHeic(buffer) {
  return buffer.length >= 12
    && buffer.toString('latin1', 4, 8) === 'ftyp'
    && MARCAS_HEIC.has(buffer.toString('latin1', 8, 12));
}

/** Lee solo la cabecera (no decodifica): sirve también para HEIC aunque Sharp no sepa decodificar HEVC. */
async function verificarDimensiones(buffer) {
  const { width, height } = await sharp(buffer).metadata();
  if (!(width > 0 && height > 0)) throw new Error('dimensiones ilegibles');
  if (width * height > MAX_PIXELES) throw new VelitasError(422, 'FOTO_INVALIDA', MENSAJE_FOTO_GRANDE);
}

// Los binarios precompilados de Sharp no decodifican HEVC; heic-convert lo hace en JavaScript, en un
// worker aparte para no congelar el proceso compartido de Mantix (ver convertidorHeic.js).
function crearServicioFotos({ dir, convertirHeic = crearConvertidorHeic(), logger = loggerMantix }) {
  async function procesar(buffer) {
    const esBuffer = Buffer.isBuffer(buffer);
    const heic = esBuffer && esHeic(buffer);
    try {
      if (!esBuffer) throw new TypeError('sin archivo');
      await verificarDimensiones(buffer);
      const entrada = heic ? await convertirHeic(buffer) : buffer;
      const opciones = { limitInputPixels: MAX_PIXELES };
      const { format } = await sharp(entrada, opciones).metadata();
      if (!FORMATOS.includes(format)) throw new Error('formato no admitido');
      // Calidad alta: la foto se proyecta en una pantalla grande.
      const { data, info } = await sharp(entrada, opciones)
        .rotate()
        .resize({ width: LADO_MAXIMO, height: LADO_MAXIMO, fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 86, mozjpeg: true })
        .toBuffer({ resolveWithObject: true });
      return { jpg: data, ancho: info.width, alto: info.height };
    } catch (err) {
      if (err instanceof VelitasError) throw err;
      // El usuario solo ve el 422; aquí queda la causa sin contenido ni nombre del archivo.
      logger.error('velitas: no se pudo procesar una foto', {
        nombre: err && err.name, codigo: err && err.code, heic, bytes: esBuffer ? buffer.length : 0,
      });
      throw new VelitasError(422, 'FOTO_INVALIDA', MENSAJE_FOTO);
    }
  }

  async function guardar({ jpg }) {
    await fs.promises.mkdir(dir(), { recursive: true });
    const nombre = `${crypto.randomUUID()}.jpg`;
    await fs.promises.writeFile(path.join(dir(), nombre), jpg);
    return { nombre, bytes: jpg.length };
  }

  async function borrar(nombres) {
    await Promise.all(nombres.map((nombre) => {
      const destino = ruta(nombre);
      return destino ? fs.promises.unlink(destino).catch(() => {}) : null;
    }));
  }

  /** Gira una foto guardada (90, 180 o 270 grados a la derecha) y la guarda con otro nombre. */
  async function girar(nombre, grados) {
    const origen = ruta(nombre);
    if (!origen) throw new Error('foto no encontrada');
    const { data, info } = await sharp(await fs.promises.readFile(origen))
      .rotate(grados)
      .jpeg({ quality: 90, mozjpeg: true })
      .toBuffer({ resolveWithObject: true });
    const guardada = await guardar({ jpg: data });
    return { ...guardada, ancho: info.width, alto: info.height };
  }

  function ruta(nombre) {
    return NOMBRE_VALIDO.test(nombre) ? path.join(dir(), nombre) : null;
  }

  return { procesar, guardar, borrar, ruta, girar };
}

module.exports = {
  crearServicioFotos, esHeic, MENSAJE_FOTO, MENSAJE_FOTO_GRANDE, MAX_PIXELES,
};
