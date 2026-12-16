/**
 * conTope: la carrera de una lectura del ERP contra el tope de tiempo
 * (spec 2026-12-16). La usan datosServicio y ordenParque.
 */
const { conTope, TIEMPO_ERP_MS, ERP_ERROR } = require('../src/sv/utils/conTope');

afterEach(() => jest.useRealTimers());

describe('conTope', () => {
  test('el tope del ERP es de 10 s y el aviso es el de siempre', () => {
    expect(TIEMPO_ERP_MS).toBe(10000);
    expect(ERP_ERROR).toBe('No se pudieron leer los datos del ERP.');
  });

  test('si la promesa llega a tiempo devuelve su valor y limpia el temporizador', async () => {
    jest.useFakeTimers();
    await expect(conTope(Promise.resolve({ a: 1 }), 10000)).resolves.toEqual({ aTiempo: true, valor: { a: 1 } });
    expect(jest.getTimerCount()).toBe(0);
  });

  test('antes del tope sigue esperando', async () => {
    jest.useFakeTimers();
    let listo = false;
    conTope(new Promise(() => {}), 10000).then(() => { listo = true; });
    await jest.advanceTimersByTimeAsync(9999);
    expect(listo).toBe(false);
  });

  test('si se pasa del tope devuelve aTiempo false', async () => {
    jest.useFakeTimers();
    const r = conTope(new Promise(() => {}), 10000);
    await jest.advanceTimersByTimeAsync(10000);
    await expect(r).resolves.toEqual({ aTiempo: false });
  });

  test('si la promesa falla antes del tope lanza ese error y limpia el temporizador', async () => {
    jest.useFakeTimers();
    await expect(conTope(Promise.reject(new Error('caída')), 10000)).rejects.toThrow('caída');
    expect(jest.getTimerCount()).toBe(0);
  });

  test('un rechazo tardío, ya vencido el tope, no queda sin atender', async () => {
    jest.useFakeTimers();
    const sinAtender = jest.fn();
    process.on('unhandledRejection', sinAtender);
    try {
      let rechazar;
      const lenta = new Promise((_, reject) => { rechazar = reject; });
      const r = conTope(lenta, 10000);
      await jest.advanceTimersByTimeAsync(10000);
      await expect(r).resolves.toEqual({ aTiempo: false });
      rechazar(new Error('tarde'));
      jest.useRealTimers();
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setImmediate(resolve));
      expect(sinAtender).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', sinAtender);
    }
  });
});
