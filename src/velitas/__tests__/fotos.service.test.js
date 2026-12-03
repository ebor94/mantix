const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');
const { crearServicioFotos } = require('../services/fotos.service');
const img = require('../testing/imagenes');

const logger = { error: jest.fn() };
let dir;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'velitas-fotos-')); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
const servicio = (extra = {}) => crearServicioFotos({ dir: () => dir, logger, ...extra });

test('devuelve JPG con sus dimensiones, ya girado según EXIF', async () => {
  const r = await servicio().procesar(await img.jpgOrientacion6());
  expect(r).toMatchObject({ ancho: 30, alto: 40 });
  expect((await sharp(r.jpg).metadata()).format).toBe('jpeg');
});

test('PNG y WebP se convierten a JPG', async () => {
  for (const b of [await img.png(), await img.webp()]) {
    expect((await sharp((await servicio().procesar(b)).jpg).metadata()).format).toBe('jpeg');
  }
});

test('reduce a 2000 px el lado mayor', async () => {
  const r = await servicio().procesar(await img.jpg(3000, 1500));
  expect([r.ancho, r.alto]).toEqual([2000, 1000]);
});

test('lo que no es imagen es 422', async () => {
  await expect(servicio().procesar(Buffer.from('no soy foto'))).rejects.toMatchObject({ statusCode: 422 });
});

test('guardar escribe un archivo con nombre UUID y ruta() solo acepta esos nombres', async () => {
  const s = servicio();
  const { nombre, bytes } = await s.guardar({ jpg: Buffer.from('abc') });
  expect(bytes).toBe(3);
  expect(fs.readFileSync(s.ruta(nombre)).toString()).toBe('abc');
  expect(s.ruta('../../etc/passwd')).toBeNull();
});
