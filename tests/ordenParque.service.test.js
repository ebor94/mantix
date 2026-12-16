/**
 * ordenParque.deNumero (spec 2026-12-16): la orden de parque del ERP con el
 * tope de 10 s. ERP y logger simulados: nunca se conecta.
 */
jest.mock('../src/h360/services/karingsoft.service', () => ({ configurado: jest.fn(), ordenParque: jest.fn() }));
jest.mock('../src/utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));

const ks = require('../src/h360/services/karingsoft.service');
const logger = require('../src/utils/logger');
const { deNumero } = require('../src/sv/services/ordenParque');

const ERP_ERROR = 'No se pudieron leer los datos del ERP.';
const VACIAS = { orden: null, lotes: [], exhumaciones: [], cremaciones: [], responsables: [] };
const LEIDA = {
  encontrada: true,
  orden: { sede: 'PARQUE CEMENTERIO', titular: { nombre: 'MARTA GOMEZ RUIZ', telefono: '3001234567' } },
  lotes: [{ vinculo: 'orden', ubicacion: 'B-12' }],
  exhumaciones: [{ fecha: '2031-01-15', procedimiento: null, observaciones: null }],
  cremaciones: [],
  responsables: [{ nombre: 'LUIS GOMEZ', telefono: '3109876543', parentesco: 'HIJO', email: null }]
};

beforeEach(() => {
  jest.resetAllMocks();
  ks.configurado.mockReturnValue(true);
});
afterEach(() => jest.useRealTimers());

test('orden encontrada: las cinco partes y sin erp_error', async () => {
  ks.ordenParque.mockResolvedValue(LEIDA);
  await expect(deNumero('024132')).resolves.toEqual({ ...LEIDA, erp_error: null });
  expect(ks.ordenParque).toHaveBeenCalledWith('024132');
});

test('orden no encontrada: encontrada false, sin erp_error y sin datos', async () => {
  ks.ordenParque.mockResolvedValue({ encontrada: false });
  await expect(deNumero('024132')).resolves.toEqual({ encontrada: false, erp_error: null, ...VACIAS });
});

test('ERP sin configurar: erp_error, aviso en el log y sin consultar', async () => {
  ks.configurado.mockReturnValue(false);
  await expect(deNumero('024132')).resolves.toEqual({ encontrada: null, erp_error: ERP_ERROR, ...VACIAS });
  expect(ks.ordenParque).not.toHaveBeenCalled();
  expect(logger.warn).toHaveBeenCalledWith('[ORDEN_PARQUE] el ERP no está configurado (KS_HOST, KS_DATABASE, KS_USER)');
});

test('si el ERP falla: erp_error y el motivo en el log', async () => {
  ks.ordenParque.mockRejectedValue(new Error('conexión rechazada'));
  await expect(deNumero('024132')).resolves.toEqual({ encontrada: null, erp_error: ERP_ERROR, ...VACIAS });
  expect(logger.error).toHaveBeenCalledWith('[ORDEN_PARQUE] no se pudieron leer los datos del ERP: conexión rechazada');
});

test('si el ERP no responde en 10 s: erp_error y aviso de tope', async () => {
  jest.useFakeTimers();
  ks.ordenParque.mockReturnValue(new Promise(() => {}));
  const pendiente = deNumero('024132');
  await jest.advanceTimersByTimeAsync(10000);
  await expect(pendiente).resolves.toEqual({ encontrada: null, erp_error: ERP_ERROR, ...VACIAS });
  expect(logger.error).toHaveBeenCalledWith('[ORDEN_PARQUE] el ERP no respondió en 10 s');
});

test('a tiempo, el log lleva solo los ms: ni número, ni nombres, ni teléfonos', async () => {
  ks.ordenParque.mockResolvedValue(LEIDA);
  await deNumero('024132');
  expect(logger.info).toHaveBeenCalledWith(expect.stringMatching(/^\[ORDEN_PARQUE\] erp ms=\d+$/));
  const todo = JSON.stringify([logger.info.mock.calls, logger.warn.mock.calls, logger.error.mock.calls]);
  expect(todo).not.toMatch(/024132|MARTA|3001234567|LUIS|3109876543/);
});
