const sharp = require('sharp');
const { componerRecuerdo, geometria, modoEncuadre, HUECO } = require('../services/recuerdo.service');
const img = require('../testing/imagenes');

test('modo y geometría replican el CSS de la pantalla', () => {
  expect(modoEncuadre(900, 1200)).toBe('cubrir');
  expect(modoEncuadre(1920, 1080)).toBe('contener');
  // Vertical 3:4 llena el ancho del hueco y recorta abajo más que arriba (object-position 50% 28%).
  const g = geometria(900, 1200);
  expect(g.w).toBeCloseTo(HUECO.ancho);
  expect(g.left).toBeCloseTo(0);
  expect(g.top).toBeCloseTo((HUECO.alto - g.h) * 0.28);
  // Manual: el punto (x, y) de la foto queda en el centro del hueco.
  const m = geometria(900, 1200, { zoom: 2, x: 50, y: 90 });
  expect(m.left + 0.5 * m.w).toBeCloseTo(HUECO.ancho / 2);
  expect(m.top + 0.9 * m.h).toBeCloseTo(HUECO.alto / 2);
});

test('produce un JPG 1200 × 675 con el marco, en cualquier modo', async () => {
  const jpg = await img.jpg(900, 1200);
  for (const encuadre of [null, { zoom: 5, x: 0, y: 100 }, { zoom: 0.3, x: 50, y: 50 }]) {
    const salida = await componerRecuerdo({ jpg, ancho: 900, alto: 1200, nombre: 'María Celina Gómez Gómez de los Ángeles', encuadre });
    expect(await sharp(salida).metadata()).toMatchObject({ format: 'jpeg', width: 1200, height: 675 });
  }
  const ancha = await img.jpg(1600, 600);
  const salida = await componerRecuerdo({ jpg: ancha, ancho: 1600, alto: 600, nombre: 'José' });
  expect((await sharp(salida).metadata()).width).toBe(1200);
});
