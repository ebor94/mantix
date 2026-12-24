jest.mock('../src/sv/services/homenajesSala.repo', () => ({ exequiasDe: jest.fn(), asistenciasConContrato: jest.fn(), solicitanteDeContrato: jest.fn() }));
jest.mock('../src/h360/services/karingsoft.service', () => ({
  ...jest.requireActual('../src/h360/services/karingsoft.service'),
  configurado: jest.fn(),
  resumenServicios: jest.fn()
}));
jest.mock('../src/utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));

const repo = require('../src/sv/services/homenajesSala.repo');
const ks = require('../src/h360/services/karingsoft.service');
const logger = require('../src/utils/logger');
const datosServicio = require('../src/sv/services/datosServicio');

const ERP_ERROR = 'No se pudieron leer los datos del ERP.';
const VACIO = {
  tipo_servicio: null, convenio: null, destino_final: null, observaciones: null, exequias: [],
  ser_querido: null, contratante: null, solicitante: null
};
const H = (id, extra = {}) => ({ id, asistencia_id: id * 10, contrato: `C-${id}`, ...extra });
const ORDEN = (extra = {}) => ({
  tipo_servicio: 'PLAN EXEQUIAL', convenio: 'COOMEVA',
  destino_final: { tipo: 'Inhumación', lugar: 'JARDINES LOS OLIVOS' },
  observaciones: 'Llegan a las 3', exequia: null, ...extra
});
const EXQ = (extra = {}) => ({
  asistencia_id: 550, tipo: 'EXEQUIA', fecha: '2026-12-04', hora: '14:30',
  lugar: 'Calle 10', parroquia: 'Parroquia San José', ...extra
});

beforeEach(() => {
  jest.resetAllMocks();
  ks.configurado.mockReturnValue(true);
  ks.resumenServicios.mockResolvedValue({});
  repo.exequiasDe.mockResolvedValue([]);
  repo.asistenciasConContrato.mockResolvedValue([]);
  repo.solicitanteDeContrato.mockResolvedValue(null);
});

describe('datosServicio.armar', () => {
  test('una entrada por homenaje; sin datos, campos en null y sin exequias', async () => {
    const r = await datosServicio.armar([H(55, { contrato: null, asistencia_id: null })]);
    expect(r).toEqual({ erp_error: null, servicios: { 55: VACIO } });
  });

  test('copia la orden del ERP que corresponde a su contrato', async () => {
    ks.resumenServicios.mockResolvedValue({ 'C-55': ORDEN() });
    const r = await datosServicio.armar([H(55)]);
    expect(r.servicios[55]).toEqual({
      tipo_servicio: 'PLAN EXEQUIAL', convenio: 'COOMEVA',
      destino_final: { tipo: 'Inhumación', lugar: 'JARDINES LOS OLIVOS' },
      observaciones: 'Llegan a las 3', exequias: [],
      ser_querido: null, contratante: null, solicitante: null
    });
  });

  test('cada homenaje trae el ser querido, el contratante y el solicitante de su orden (spec 2026-12-24)', async () => {
    ks.resumenServicios.mockResolvedValue({
      'C-55': ORDEN({
        ser_querido: 'PEREZ GOMEZ LUIS',
        contratante: { nombre: 'MARTA GOMEZ RUIZ', telefono: '3001234567' },
        solicitante: { nombre: 'ANA RUIZ', telefono: '3001112233' }
      })
    });
    const r = await datosServicio.armar([H(55), H(56, { contrato: 'C-OTRO' })]);
    expect(r.servicios[55].ser_querido).toBe('PEREZ GOMEZ LUIS');
    expect(r.servicios[55].contratante).toEqual({ nombre: 'MARTA GOMEZ RUIZ', telefono: '3001234567' });
    expect(r.servicios[55].solicitante).toEqual({ nombre: 'ANA RUIZ', telefono: '3001112233' });
    expect(r.servicios[56].ser_querido).toBeNull();
    expect(r.servicios[56].contratante).toBeNull();
    expect(r.servicios[56].solicitante).toBeNull();
  });

  test('las exequias de H360 van primero, en su orden, y la del ERP no se agrega', async () => {
    repo.exequiasDe.mockResolvedValue([
      EXQ(),
      EXQ({ tipo: 'CEREMONIA', fecha: '2026-12-05', hora: null, parroquia: null, lugar: 'Capilla del cementerio' })
    ]);
    ks.resumenServicios.mockResolvedValue({ 'C-55': ORDEN({ exequia: { fecha: '2026-12-04', hora: '9:00 AM', lugar: 'OTRA' } }) });
    const r = await datosServicio.armar([H(55)]);
    expect(r.servicios[55].exequias).toEqual([
      { origen: 'H360', tipo: 'Exequia', fecha: '2026-12-04', hora: '2:30 PM', lugar: 'Parroquia San José' },
      { origen: 'H360', tipo: 'Ceremonia', fecha: '2026-12-05', hora: '', lugar: 'Capilla del cementerio' }
    ]);
  });

  test('sin exequias en H360 usa la del ERP', async () => {
    ks.resumenServicios.mockResolvedValue({
      'C-55': ORDEN({ exequia: { fecha: '2026-12-04', hora: '2:30 PM', lugar: 'PARROQUIA SAN JOSE' } })
    });
    const r = await datosServicio.armar([H(55)]);
    expect(r.servicios[55].exequias).toEqual([
      { origen: 'ERP', tipo: 'Exequia', fecha: '2026-12-04', hora: '2:30 PM', lugar: 'PARROQUIA SAN JOSE' }
    ]);
  });

  test('un tipo desconocido de H360 pasa tal cual y sin parroquia queda el lugar', async () => {
    repo.exequiasDe.mockResolvedValue([EXQ({ tipo: 'MISA', parroquia: '  ', lugar: 'Capilla', hora: '09:00' })]);
    const r = await datosServicio.armar([H(55)]);
    expect(r.servicios[55].exequias[0]).toEqual({
      origen: 'H360', tipo: 'MISA', fecha: '2026-12-04', hora: '9:00 AM', lugar: 'Capilla'
    });
  });

  test('pide exequias sin asistencias repetidas ni nulas y al ERP solo los contratos que hay', async () => {
    ks.resumenServicios.mockResolvedValue({ 'C-55': ORDEN() });
    const r = await datosServicio.armar([
      H(55, { asistencia_id: 550, contrato: ' C-55 ' }),
      H(56, { asistencia_id: 550, contrato: 'C-55' }),
      H(57, { asistencia_id: null, contrato: null }),
      H(58, { asistencia_id: 580, contrato: '  ' })
    ]);
    expect(repo.exequiasDe).toHaveBeenCalledWith([550, 580]);
    expect(ks.resumenServicios).toHaveBeenCalledWith(['C-55'], { conPersonas: true });
    expect(r.servicios[55].convenio).toBe('COOMEVA');
    expect(r.servicios[57]).toEqual(VACIO);
  });

  test('sin contratos no llama al ERP ni marca error, aunque no esté configurado', async () => {
    ks.configurado.mockReturnValue(false);
    const r = await datosServicio.armar([H(55, { contrato: null })]);
    expect(r.erp_error).toBeNull();
    expect(ks.resumenServicios).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  test('con el ERP sin configurar: erp_error, aviso en el log y las exequias de H360 igual', async () => {
    ks.configurado.mockReturnValue(false);
    repo.exequiasDe.mockResolvedValue([EXQ()]);
    const r = await datosServicio.armar([H(55)]);
    expect(r.erp_error).toBe(ERP_ERROR);
    expect(ks.resumenServicios).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(r.servicios[55].exequias).toHaveLength(1);
    expect(r.servicios[55].exequias[0].origen).toBe('H360');
    expect(r.servicios[55].convenio).toBeNull();
  });

  test('si el ERP falla: erp_error, el error en el log y las exequias de H360 igual', async () => {
    ks.resumenServicios.mockRejectedValue(new Error('Failed to connect to x:1433 in 15000ms'));
    repo.exequiasDe.mockResolvedValue([EXQ()]);
    const r = await datosServicio.armar([H(55)]);
    expect(r.erp_error).toBe(ERP_ERROR);
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('Failed to connect to x:1433 in 15000ms'));
    expect(r.servicios[55].exequias[0].origen).toBe('H360');
    expect(r.servicios[55].tipo_servicio).toBeNull();
  });

  test('si falla la lectura de exequias de H360, el error sube', async () => {
    repo.exequiasDe.mockRejectedValue(new Error('db caída'));
    await expect(datosServicio.armar([H(55)])).rejects.toThrow('db caída');
  });

  test('sin homenajes devuelve servicios vacíos sin consultar', async () => {
    expect(await datosServicio.armar([])).toEqual({ erp_error: null, servicios: {} });
    expect(ks.resumenServicios).not.toHaveBeenCalled();
  });

  describe('tope de tiempo del ERP', () => {
    afterEach(() => jest.useRealTimers());

    test('si el ERP no responde en 10 s: erp_error, aviso en el log y las exequias de H360 igual', async () => {
      jest.useFakeTimers();
      ks.resumenServicios.mockReturnValue(new Promise(() => {}));
      repo.exequiasDe.mockResolvedValue([EXQ()]);
      const pendiente = datosServicio.armar([H(55)]);
      await jest.advanceTimersByTimeAsync(10000);
      const r = await pendiente;
      expect(r.erp_error).toBe(ERP_ERROR);
      expect(r.servicios[55].exequias[0].origen).toBe('H360');
      expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('no respondió en 10 s'));
    });

    test('si el ERP responde a tiempo no hay aviso de tope y se registra solo el tamaño y los ms', async () => {
      ks.resumenServicios.mockResolvedValue({ 'C-55': ORDEN() });
      const r = await datosServicio.armar([H(55)]);
      expect(r.erp_error).toBeNull();
      expect(logger.error).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith(expect.stringMatching(/^\[SALA_SERVICIOS\] erp n=1 ms=\d+$/));
    });

    test('un rechazo tardío del ERP, ya vencido el tope, no queda sin atender', async () => {
      jest.useFakeTimers();
      let rechazar;
      ks.resumenServicios.mockReturnValue(new Promise((_, rej) => { rechazar = rej; }));
      const sinAtender = jest.fn();
      process.on('unhandledRejection', sinAtender);
      try {
        const pendiente = datosServicio.armar([H(55)]);
        await jest.advanceTimersByTimeAsync(10000);
        const r = await pendiente;
        expect(r.erp_error).toBe(ERP_ERROR);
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
});

describe('datosServicio.deContrato', () => {
  const CONTRATANTE = { nombre: 'MARTA GOMEZ RUIZ', telefono: '3001234567' };

  test('orden conocida: datos del ERP, contratante y encontrada', async () => {
    ks.resumenServicios.mockResolvedValue({ 42662: ORDEN({ contratante: CONTRATANTE }) });
    const r = await datosServicio.deContrato('42662');
    expect(ks.resumenServicios).toHaveBeenCalledWith(['42662'], { conPersonas: true });
    expect(r).toEqual({
      erp_error: null,
      encontrada: true,
      ser_querido: null,
      contratante: CONTRATANTE,
      solicitante: null,
      servicio: {
        tipo_servicio: 'PLAN EXEQUIAL', convenio: 'COOMEVA',
        destino_final: { tipo: 'Inhumación', lugar: 'JARDINES LOS OLIVOS' },
        observaciones: 'Llegan a las 3', exequias: []
      }
    });
  });

  test('las exequias de H360 son las de las asistencias con ese contrato y van primero', async () => {
    repo.asistenciasConContrato.mockResolvedValue([550, 551]);
    repo.exequiasDe.mockResolvedValue([EXQ()]);
    ks.resumenServicios.mockResolvedValue({ 42662: ORDEN({ exequia: { fecha: '2026-12-04', hora: '9:00 AM', lugar: 'OTRA' } }) });
    const r = await datosServicio.deContrato('42662');
    expect(repo.asistenciasConContrato).toHaveBeenCalledWith('42662');
    expect(repo.exequiasDe).toHaveBeenCalledWith([550, 551]);
    expect(r.servicio.exequias).toEqual([
      { origen: 'H360', tipo: 'Exequia', fecha: '2026-12-04', hora: '2:30 PM', lugar: 'Parroquia San José' }
    ]);
  });

  test('sin exequias en H360 usa la del ERP', async () => {
    ks.resumenServicios.mockResolvedValue({
      42662: ORDEN({ exequia: { fecha: '2026-12-04', hora: '2:30 PM', lugar: 'PARROQUIA SAN JOSE' } })
    });
    const r = await datosServicio.deContrato('42662');
    expect(r.servicio.exequias).toEqual([
      { origen: 'ERP', tipo: 'Exequia', fecha: '2026-12-04', hora: '2:30 PM', lugar: 'PARROQUIA SAN JOSE' }
    ]);
  });

  test('orden que el ERP no conoce: encontrada false, sin contratante, y las exequias de H360 igual', async () => {
    repo.asistenciasConContrato.mockResolvedValue([550]);
    repo.exequiasDe.mockResolvedValue([EXQ()]);
    const r = await datosServicio.deContrato('42662');
    expect(r.erp_error).toBeNull();
    expect(r.encontrada).toBe(false);
    expect(r.contratante).toBeNull();
    expect(r.servicio.convenio).toBeNull();
    expect(r.servicio.exequias).toHaveLength(1);
  });

  test('si el ERP falla: erp_error, encontrada null y el log con la etiqueta de la ficha', async () => {
    ks.resumenServicios.mockRejectedValue(new Error('Failed to connect to x:1433 in 15000ms'));
    repo.asistenciasConContrato.mockResolvedValue([550]);
    repo.exequiasDe.mockResolvedValue([EXQ()]);
    const r = await datosServicio.deContrato('42662');
    expect(r.erp_error).toBe(ERP_ERROR);
    expect(r.encontrada).toBeNull();
    expect(r.contratante).toBeNull();
    expect(r.servicio.exequias[0].origen).toBe('H360');
    expect(logger.error).toHaveBeenCalledWith(expect.stringMatching(/^\[PROSPECTO_ORDEN\] no se pudieron leer los datos del ERP: /));
  });

  test('con el ERP sin configurar: erp_error y encontrada null', async () => {
    ks.configurado.mockReturnValue(false);
    const r = await datosServicio.deContrato('42662');
    expect(r).toMatchObject({ erp_error: ERP_ERROR, encontrada: null, contratante: null });
    expect(ks.resumenServicios).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/^\[PROSPECTO_ORDEN\] el ERP no está configurado/));
  });

  test('el log lleva solo el tamaño y los ms, nunca el contratante', async () => {
    ks.resumenServicios.mockResolvedValue({ 42662: ORDEN({ contratante: CONTRATANTE }) });
    await datosServicio.deContrato('42662');
    expect(logger.info).toHaveBeenCalledWith(expect.stringMatching(/^\[PROSPECTO_ORDEN\] erp n=1 ms=\d+$/));
    const todo = JSON.stringify([logger.info.mock.calls, logger.warn.mock.calls, logger.error.mock.calls]);
    expect(todo).not.toMatch(/MARTA|3001234567/);
  });

  test('si falla la lectura de asistencias de H360, el error sube', async () => {
    repo.asistenciasConContrato.mockRejectedValue(new Error('db caída'));
    await expect(datosServicio.deContrato('42662')).rejects.toThrow('db caída');
  });

  test('si el ERP no responde en 10 s: erp_error y encontrada null', async () => {
    jest.useFakeTimers();
    try {
      ks.resumenServicios.mockReturnValue(new Promise(() => {}));
      const pendiente = datosServicio.deContrato('42662');
      await jest.advanceTimersByTimeAsync(10000);
      const r = await pendiente;
      expect(r.erp_error).toBe(ERP_ERROR);
      expect(r.encontrada).toBeNull();
      expect(logger.error).toHaveBeenCalledWith('[PROSPECTO_ORDEN] el ERP no respondió en 10 s');
    } finally {
      jest.useRealTimers();
    }
  });

  test('el servicio de la ficha no trae el ser querido, ni el contratante, ni el solicitante', async () => {
    ks.resumenServicios.mockResolvedValue({ 42662: ORDEN({ ser_querido: 'PEREZ GOMEZ LUIS', contratante: CONTRATANTE }) });
    repo.solicitanteDeContrato.mockResolvedValue({ nombre_contacto: 'ANA RUIZ', telefono_contacto: '3001112233' });
    const r = await datosServicio.deContrato('42662');
    expect(r.servicio).not.toHaveProperty('ser_querido');
    expect(r.servicio).not.toHaveProperty('contratante');
    expect(r.servicio).not.toHaveProperty('solicitante');
    expect(r.contratante).toEqual(CONTRATANTE);
  });

  test('sin solicitante en el ERP, el solicitante es el contacto de la asistencia de H360', async () => {
    ks.resumenServicios.mockResolvedValue({ 42662: ORDEN({ ser_querido: 'PEREZ GOMEZ LUIS', contratante: CONTRATANTE, solicitante: null }) });
    repo.solicitanteDeContrato.mockResolvedValue({ nombre_contacto: '  ANA   RUIZ ', telefono_contacto: ' 3001112233 ' });
    const r = await datosServicio.deContrato('42662');
    expect(repo.solicitanteDeContrato).toHaveBeenCalledWith('42662');
    expect(r.ser_querido).toBe('PEREZ GOMEZ LUIS');
    expect(r.contratante).toEqual(CONTRATANTE);
    expect(r.solicitante).toEqual({ nombre: 'ANA RUIZ', telefono: '3001112233' });
  });

  test('el solicitante del ERP va antes que el contacto de H360 (spec 2026-12-24)', async () => {
    ks.resumenServicios.mockResolvedValue({
      42662: ORDEN({ contratante: CONTRATANTE, solicitante: { nombre: 'LUZ PEREZ', telefono: '3205556677' } })
    });
    repo.solicitanteDeContrato.mockResolvedValue({ nombre_contacto: 'ANA RUIZ', telefono_contacto: '3001112233' });
    const r = await datosServicio.deContrato('42662');
    expect(r.contratante).toEqual(CONTRATANTE);
    expect(r.solicitante).toEqual({ nombre: 'LUZ PEREZ', telefono: '3205556677' });
  });

  test('un solicitante del ERP sin nombre no cuenta: gana el contacto de H360 entero (spec 2026-12-24 ajuste final)', async () => {
    ks.resumenServicios.mockResolvedValue({
      42662: ORDEN({ contratante: CONTRATANTE, solicitante: { nombre: null, telefono: '3205556677' } })
    });
    repo.solicitanteDeContrato.mockResolvedValue({ nombre_contacto: 'ANA RUIZ', telefono_contacto: '3001112233' });
    const r = await datosServicio.deContrato('42662');
    expect(r.contratante).toEqual(CONTRATANTE);
    expect(r.solicitante).toEqual({ nombre: 'ANA RUIZ', telefono: '3001112233' });
  });

  test('el solicitante sale aunque el ERP no conozca la orden o falle', async () => {
    repo.solicitanteDeContrato.mockResolvedValue({ nombre_contacto: 'ANA RUIZ', telefono_contacto: null });
    const noConoce = await datosServicio.deContrato('42662');
    expect(noConoce).toMatchObject({
      encontrada: false, ser_querido: null, contratante: null, solicitante: { nombre: 'ANA RUIZ', telefono: null }
    });
    ks.resumenServicios.mockRejectedValue(new Error('Failed to connect'));
    const caido = await datosServicio.deContrato('42662');
    expect(caido).toMatchObject({
      erp_error: ERP_ERROR, encontrada: null, ser_querido: null, contratante: null, solicitante: { nombre: 'ANA RUIZ', telefono: null }
    });
  });

  test('solicitante con solo teléfono: nombre null; sin datos: null', async () => {
    repo.solicitanteDeContrato.mockResolvedValue({ nombre_contacto: '   ', telefono_contacto: '3001112233' });
    expect((await datosServicio.deContrato('42662')).solicitante).toEqual({ nombre: null, telefono: '3001112233' });
    repo.solicitanteDeContrato.mockResolvedValue({ nombre_contacto: ' ', telefono_contacto: null });
    expect((await datosServicio.deContrato('42662')).solicitante).toBeNull();
    repo.solicitanteDeContrato.mockResolvedValue(null);
    expect((await datosServicio.deContrato('42662')).solicitante).toBeNull();
  });

  test('si falla la lectura del solicitante en H360, el error sube', async () => {
    repo.solicitanteDeContrato.mockRejectedValue(new Error('db caída'));
    await expect(datosServicio.deContrato('42662')).rejects.toThrow('db caída');
  });

  test('el log no lleva el ser querido ni el solicitante', async () => {
    ks.resumenServicios.mockResolvedValue({
      42662: ORDEN({ ser_querido: 'PEREZ GOMEZ LUIS', contratante: CONTRATANTE, solicitante: { nombre: 'LUZ PEREZ', telefono: '3205556677' } })
    });
    repo.solicitanteDeContrato.mockResolvedValue({ nombre_contacto: 'ANA RUIZ', telefono_contacto: '3001112233' });
    await datosServicio.deContrato('42662');
    const todo = JSON.stringify([logger.info.mock.calls, logger.warn.mock.calls, logger.error.mock.calls]);
    expect(todo).not.toMatch(/PEREZ|ANA RUIZ|3001112233|3205556677/);
  });
});

describe('datosServicio.personasDe (spec 2026-12-24)', () => {
  const CONTRATANTE = { nombre: 'MARTA GOMEZ RUIZ', telefono: '3001234567' };
  const SOLICITANTE = { nombre: 'LUZ PEREZ', telefono: '3205556677' };
  const NINGUNO = { contratante: null, solicitante: null };

  test('devuelve el contratante y el solicitante de la orden y pide el resumen con las personas', async () => {
    ks.resumenServicios.mockResolvedValue({ 'C-9': ORDEN({ contratante: CONTRATANTE, solicitante: SOLICITANTE }) });
    expect(await datosServicio.personasDe(' C-9 ')).toEqual({ contratante: CONTRATANTE, solicitante: SOLICITANTE });
    expect(ks.resumenServicios).toHaveBeenCalledWith(['C-9'], { conPersonas: true });
    expect(logger.info).toHaveBeenCalledWith(expect.stringMatching(/^\[SALA_ATENDER\] erp n=1 ms=\d+$/));
  });

  test('orden sin personas o que el ERP no conoce: las dos en null', async () => {
    ks.resumenServicios
      .mockResolvedValueOnce({ 'C-9': ORDEN({ contratante: null, solicitante: null }) })
      .mockResolvedValueOnce({ 'C-9': ORDEN() })
      .mockResolvedValueOnce({});
    expect(await datosServicio.personasDe('C-9')).toEqual(NINGUNO);
    expect(await datosServicio.personasDe('C-9')).toEqual(NINGUNO);
    expect(await datosServicio.personasDe('C-9')).toEqual(NINGUNO);
  });

  test.each([[null], [undefined], [''], ['   ']])('sin contrato (%p) devuelve las dos en null sin leer el ERP', async (contrato) => {
    expect(await datosServicio.personasDe(contrato)).toEqual(NINGUNO);
    expect(ks.resumenServicios).not.toHaveBeenCalled();
  });

  test('con el ERP sin configurar devuelve las dos en null y avisa con su etiqueta', async () => {
    ks.configurado.mockReturnValue(false);
    expect(await datosServicio.personasDe('C-9')).toEqual(NINGUNO);
    expect(ks.resumenServicios).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/^\[SALA_ATENDER\] el ERP no está configurado/));
  });

  test('si el ERP falla devuelve las dos en null sin lanzar', async () => {
    ks.resumenServicios.mockRejectedValue(new Error('Failed to connect to x:1433 in 15000ms'));
    expect(await datosServicio.personasDe('C-9')).toEqual(NINGUNO);
    expect(logger.error).toHaveBeenCalledWith(expect.stringMatching(/^\[SALA_ATENDER\] no se pudieron leer los datos del ERP: /));
  });

  test('si el ERP no responde en 10 s devuelve las dos en null', async () => {
    jest.useFakeTimers();
    try {
      ks.resumenServicios.mockReturnValue(new Promise(() => {}));
      const pendiente = datosServicio.personasDe('C-9');
      await jest.advanceTimersByTimeAsync(10000);
      expect(await pendiente).toEqual(NINGUNO);
      expect(logger.error).toHaveBeenCalledWith('[SALA_ATENDER] el ERP no respondió en 10 s');
    } finally {
      jest.useRealTimers();
    }
  });

  test('el log no lleva el contratante ni el solicitante', async () => {
    ks.resumenServicios.mockResolvedValue({ 'C-9': ORDEN({ contratante: CONTRATANTE, solicitante: SOLICITANTE }) });
    await datosServicio.personasDe('C-9');
    const todo = JSON.stringify([logger.info.mock.calls, logger.warn.mock.calls, logger.error.mock.calls]);
    expect(todo).not.toMatch(/MARTA|LUZ|3001234567|3205556677/);
  });
});

describe('datosServicio.destinosDe (spec 2026-12-10)', () => {
  const contratos = (n) => Array.from({ length: n }, (_, i) => `C-${i + 1}`);
  const INHUMACION = { tipo: 'Inhumación', lugar: 'JARDINES LOS OLIVOS' };

  test('sin contratos no consulta el ERP', async () => {
    await expect(datosServicio.destinosDe([null, '  '])).resolves.toEqual({ porContrato: {}, erp_error: null });
    expect(ks.resumenServicios).not.toHaveBeenCalled();
  });

  test('quita repetidos y espacios, y pide 250 contratos en dos tandas de 200 y 50', async () => {
    await datosServicio.destinosDe([...contratos(250), ' C-1 ', 'C-2']);
    expect(ks.resumenServicios).toHaveBeenCalledTimes(2);
    expect(ks.resumenServicios.mock.calls[0][0]).toEqual(contratos(200));
    expect(ks.resumenServicios.mock.calls[1][0]).toEqual(contratos(250).slice(200));
  });

  test('devuelve destino final y ser querido de cada contrato que el ERP conoce', async () => {
    ks.resumenServicios.mockResolvedValue({ 'C-1': ORDEN({ ser_querido: 'Rosa Díaz' }), 'C-2': ORDEN({ destino_final: null }) });
    await expect(datosServicio.destinosDe(['C-1', 'C-2', 'C-3'])).resolves.toEqual({
      erp_error: null,
      porContrato: {
        'C-1': { destino_final: INHUMACION, ser_querido: 'Rosa Díaz' },
        'C-2': { destino_final: null, ser_querido: null }
      }
    });
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('[REPORTE_SALAS] erp n=3'));
  });

  test('si una tanda falla, las otras sirven y avisa con erp_error', async () => {
    ks.resumenServicios
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce({ 'C-201': ORDEN() });
    const r = await datosServicio.destinosDe(contratos(201));
    expect(r).toEqual({ erp_error: ERP_ERROR, porContrato: { 'C-201': { destino_final: INHUMACION, ser_querido: null } } });
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('[REPORTE_SALAS]'));
  });

  test('con el ERP sin configurar avisa sin consultarlo', async () => {
    ks.configurado.mockReturnValue(false);
    await expect(datosServicio.destinosDe(['C-1'])).resolves.toEqual({ porContrato: {}, erp_error: ERP_ERROR });
    expect(ks.resumenServicios).not.toHaveBeenCalled();
  });
});
