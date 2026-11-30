// Qué pasa cuando la asistencia entra a SALA y la velación YA terminó.
//
// Finalizar el homenaje intenta pasar el caso a APROBACION, pero lo intenta
// una sola vez. Si en ese momento la asistencia todavía no había llegado a
// SALA —el estado se mueve en otra pantalla y a veces va un día atrás—, el
// avance se rechaza y nadie lo vuelve a intentar: la velación terminó, el
// checklist de salida está lleno, y el caso se queda esperando a que alguien
// lo mueva a mano. Pasó dos veces, las dos con la asistencia llegando a SALA
// la mañana siguiente.
//
// Así que el avance se reintenta al entrar a SALA, por las dos puertas: el
// avance manual y el cierre del F-05. Lo que se prueba acá es que avanza
// cuando debe, que no avanza cuando la velación sigue abierta, y que si el
// avance falla la entrada a SALA igual se guarda — eso último es lo que el
// usuario pidió y no puede perderse por un extra.

jest.mock('../../config/db', () => ({ query: jest.fn(), getConnection: jest.fn() }));
jest.mock('../../services/glpi.service', () => ({
  crearTicket: jest.fn(), cerrarTicket: jest.fn(), agregarFollowup: jest.fn(),
  notificarTransicion: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../services/asignacionExterna.service', () => ({
  notificarAsignacion: jest.fn().mockResolvedValue(null),
  enviarOrdenPorCierreF02: jest.fn().mockResolvedValue(null),
  TRASLADOS: {},
}));

const db = require('../../config/db');
const {
  cambiarEstado, guardarEtapa, velacionFinalizada, avanzarSiLaVelacionYaCerro,
} = require('../asistencias.controller');

const ID = 77;

// ── Dobles de Express ──────────────────────────────────────────────────────
function resDoble() {
  const r = { codigo: 200, cuerpo: null };
  r.status = c => { r.codigo = c; return r };
  r.json = b => { r.cuerpo = b; return r };
  return r;
}

const reqEstado = (rol = 'supervisora') => ({
  params: { id: ID },
  body: { estado: 'SALA' },
  user: { rol, usuario: 'SUPER1', nombre: 'Supervisora Uno' },
});

const reqEtapa = (rol = 'supervisora') => ({
  params: { id: ID },
  body: { etapa: 'F05_ENTREGA', datos: { nombre_familiar: 'FAMILIA PEREZ' }, completar: true },
  user: { rol, usuario: 'SUPER1', nombre: 'Supervisora Uno' },
});

/**
 * Base de datos simulada con el estado del caso adentro.
 *
 * Se guarda el estado en una variable y los UPDATE lo mueven, en vez de
 * devolver filas fijas por orden de llamada: el reintento vuelve a leer la
 * asistencia y tiene que verla ya en SALA, igual que en producción. Con filas
 * fijas la prueba pasaría sin probar nada.
 */
function bdDoble({
  estado = 'ENCUENTRO',
  sala = null,            // null | 'ABIERTO' | 'SALIDA_REGISTRADA' | 'FINALIZADO'
  residencia = null,      // null | 'ABIERTO' | 'COMPLETADO'
  etapasCerradas = ['F05_ENTREGA'],
  fallaEn = null,         // fragmento de SQL que debe reventar
} = {}) {
  const bd = {
    estado,
    historial: [],
    etapas: new Set(etapasCerradas),
    consultas: [],
  };

  const caso = () => ({
    id: ID,
    estado: bd.estado,
    glpi_ticket_id: null,
    conductor_rol: 'tanatologo',
    viene_otra_ciudad: 0,
    traslado_otra_ciudad: 0,
    destino_final_directo: 0,
    certificado_defuncion: '12345678901234',
    contrato: 'SCR-3937',
  });

  db.query.mockImplementation(async (sql, params = []) => {
    const q = String(sql);
    bd.consultas.push(q);
    if (fallaEn && q.includes(fallaEn)) throw new Error('fallo simulado de base');

    // Primero la pregunta por la velación FINALIZADA: también nombra
    // homenajes_sala, así que si se mirara después caería en el otro caso.
    if (/homenajes_sala/.test(q) && /FINALIZADO/.test(q))
      return [[{ hay: (sala === 'FINALIZADO' || residencia === 'COMPLETADO') ? 1 : 0 }]];

    // ¿Hay velación registrada? — el portón que ya existía para entrar a SALA.
    if (/homenajes_sala/.test(q))
      return [[{ hay: (sala || residencia) ? 1 : 0 }]];

    if (/UPDATE asistencias SET \?/.test(q)) {
      if (params[0]?.estado) bd.estado = params[0].estado;
      return [{ affectedRows: 1 }];
    }
    if (/UPDATE asistencias SET estado\s*=/.test(q)) {
      bd.estado = params[0];
      return [{ affectedRows: 1 }];
    }
    if (/^\s*UPDATE asistencias/.test(q)) return [{ affectedRows: 1 }];

    if (/INSERT INTO asistencia_historial/.test(q)) {
      bd.historial.push({ desde: params[1], hasta: params[2], comentario: params[5] });
      return [{ insertId: bd.historial.length }];
    }

    if (/INSERT INTO asistencia_etapas/.test(q)) {
      if (params[4] === 1 || /completado=1/.test(q)) bd.etapas.add(params[1]);
      return [{ insertId: 1 }];
    }

    if (/FROM asistencia_etapas/.test(q)) {
      const pedidas = params.slice(1);
      return [[...bd.etapas].filter(e => pedidas.includes(e)).map(etapa => ({ etapa }))];
    }

    if (/FROM asistencias/.test(q)) return [[caso()]];
    return [[]];
  });

  return bd;
}

const aprobaciones = bd => bd.historial.filter(h => h.hasta === 'APROBACION');

beforeEach(() => {
  jest.clearAllMocks();
  // Sin base simulada no hay prueba: así una que se olvide de armarla falla
  // diciendo por qué, en vez de pasar con el estado que dejó la anterior.
  db.query.mockReset();
  db.query.mockImplementation(async () => {
    throw new Error('la prueba no armó la base simulada: falta bdDoble()');
  });
});

// ── Lo que arregla ─────────────────────────────────────────────────────────
describe('la velación ya finalizada arrastra el caso a aprobación', () => {
  test('avance manual: homenaje de sala FINALIZADO → el caso queda en APROBACION', async () => {
    const bd = bdDoble({ sala: 'FINALIZADO' });
    const res = resDoble();

    await cambiarEstado(reqEstado(), res, jest.fn());

    expect(bd.estado).toBe('APROBACION');
    expect(aprobaciones(bd)).toHaveLength(1);
    expect(aprobaciones(bd)[0].desde).toBe('SALA');
    // La respuesta trae el estado real: si dijera SALA, la pantalla volvería a
    // ofrecer el botón de avanzar sobre un caso que ya avanzó.
    expect(res.cuerpo.estado).toBe('APROBACION');
    expect(res.codigo).toBe(200);
  });

  test('cierre del F-05: homenaje de sala FINALIZADO → el caso queda en APROBACION', async () => {
    const bd = bdDoble({ sala: 'FINALIZADO', etapasCerradas: [] });
    const res = resDoble();

    await guardarEtapa(reqEtapa(), res, jest.fn());

    expect(bd.estado).toBe('APROBACION');
    expect(aprobaciones(bd)).toHaveLength(1);
    expect(res.cuerpo.asistencia.estado).toBe('APROBACION');
  });

  // El hueco es el mismo venga la velación de donde venga: residencia tiene su
  // propio avance a APROBACION al finalizar, y falla igual si el caso va atrás.
  test('la velación en residencia COMPLETADO también lo arrastra', async () => {
    const bd = bdDoble({ residencia: 'COMPLETADO' });
    await cambiarEstado(reqEstado(), resDoble(), jest.fn());
    expect(bd.estado).toBe('APROBACION');
  });

  test('por el F-05, la residencia COMPLETADO también lo arrastra', async () => {
    const bd = bdDoble({ residencia: 'COMPLETADO', etapasCerradas: [] });
    await guardarEtapa(reqEtapa(), resDoble(), jest.fn());
    expect(bd.estado).toBe('APROBACION');
  });

  // El movimiento tiene que quedar explicado en el historial: quien audite el
  // caso dentro de un año ve un salto de dos estados el mismo día.
  test('el historial deja los dos pasos, no un salto sin explicación', async () => {
    const bd = bdDoble({ sala: 'FINALIZADO' });
    await cambiarEstado(reqEstado(), resDoble(), jest.fn());

    expect(bd.historial.map(h => [h.desde, h.hasta])).toEqual([
      ['ENCUENTRO', 'SALA'],
      ['SALA', 'APROBACION'],
    ]);
    expect(bd.historial[1].comentario).toMatch(/velación ya estaba finalizada/i);
  });
});

// ── Lo que NO toca ─────────────────────────────────────────────────────────
describe('con la velación abierta el caso se queda en SALA', () => {
  test.each([
    ['sala recién abierta',     { sala: 'ABIERTO' }],
    ['sala con salida pero sin finalizar', { sala: 'SALIDA_REGISTRADA' }],
    ['residencia abierta',      { residencia: 'ABIERTO' }],
  ])('%s: entra a SALA y ahí se queda', async (_, velacion) => {
    const bd = bdDoble(velacion);
    const res = resDoble();

    await cambiarEstado(reqEstado(), res, jest.fn());

    expect(bd.estado).toBe('SALA');
    expect(aprobaciones(bd)).toHaveLength(0);
    expect(res.cuerpo.estado).toBe('SALA');
  });

  // La salida registrada es el caso delicado: el ser querido ya salió, pero el
  // formato sigue abierto y el checklist se puede seguir llenando. Dar eso por
  // velación terminada mandaría a aprobación un homenaje a medio cerrar.
  test('SALIDA_REGISTRADA no cuenta como velación terminada', async () => {
    const bd = bdDoble({ sala: 'SALIDA_REGISTRADA', etapasCerradas: [] });
    await guardarEtapa(reqEtapa(), resDoble(), jest.fn());
    expect(bd.estado).toBe('SALA');
    expect(aprobaciones(bd)).toHaveLength(0);
  });

  // El camino normal —el caso ya está en SALA y la velación finaliza después—
  // lo resuelve el avance que ya existe en homenajes_sala. Acá solo importa
  // que entrar a SALA con la velación abierta siga funcionando igual que antes.
  test('el camino normal no cambia: entra a SALA y responde 200', async () => {
    const bd = bdDoble({ sala: 'ABIERTO' });
    const res = resDoble();
    const next = jest.fn();

    await cambiarEstado(reqEstado(), res, next);

    expect(res.codigo).toBe(200);
    expect(bd.estado).toBe('SALA');
    expect(next).not.toHaveBeenCalled();
  });

  // Entrar a cualquier otro estado no tiene nada que ver con la velación: ni se
  // pregunta. Si se preguntara, un caso en ENCOFRADO con un homenaje viejo
  // finalizado podría saltar a donde no debe.
  test('avanzar a un estado que no es SALA no mira la velación', async () => {
    const bd = bdDoble({ estado: 'ENCOFRADO', sala: 'FINALIZADO', etapasCerradas: ['F06_ENCOFRADO'] });
    const res = resDoble();

    await cambiarEstado({ ...reqEstado(), body: { estado: 'ENCUENTRO' } }, res, jest.fn());

    expect(bd.estado).toBe('ENCUENTRO');
    expect(aprobaciones(bd)).toHaveLength(0);
    expect(bd.consultas.some(q => /FINALIZADO/.test(q))).toBe(false);
  });

  // El portón que ya existía: sin velación registrada no se entra a SALA. El
  // reintento no lo puede aflojar, o el caso entraría a velación sin tener
  // dónde velar.
  test('sin velación registrada sigue rechazando la entrada a SALA', async () => {
    const bd = bdDoble({});
    const res = resDoble();

    await cambiarEstado(reqEstado(), res, jest.fn());

    expect(res.codigo).toBe(409);
    expect(res.cuerpo.falta_velacion).toBe(true);
    expect(bd.estado).toBe('ENCUENTRO');
  });
});

// ── Lo que no puede tumbar la petición ─────────────────────────────────────
describe('si el reintento falla, la entrada a SALA se guarda igual', () => {
  // El fallo es a propósito en estas tres, pero no puede pasar callado: ese
  // console.warn es lo único que le queda a quien después tenga que explicar
  // por qué un caso no avanzó.
  let avisos;
  beforeEach(() => { avisos = jest.spyOn(console, 'warn').mockImplementation(() => {}) });
  afterEach(() => avisos.mockRestore());

  test('avance manual: la consulta de la velación revienta y el caso igual entra a SALA', async () => {
    const bd = bdDoble({ sala: 'FINALIZADO', fallaEn: 'FINALIZADO' });
    const res = resDoble();
    const next = jest.fn();

    await cambiarEstado(reqEstado(), res, next);

    expect(bd.estado).toBe('SALA');
    expect(res.codigo).toBe(200);
    expect(res.cuerpo.estado).toBe('SALA');
    // Nada de 500: lo que el usuario pidió se hizo.
    expect(next).not.toHaveBeenCalled();
    expect(avisos).toHaveBeenCalledWith(
      expect.stringContaining('avanzarSiLaVelacionYaCerro'), expect.anything());
  });

  test('F-05: la consulta de la velación revienta y la etapa igual queda guardada', async () => {
    const bd = bdDoble({ sala: 'FINALIZADO', etapasCerradas: [], fallaEn: 'FINALIZADO' });
    const res = resDoble();
    const next = jest.fn();

    await guardarEtapa(reqEtapa(), res, next);

    expect(bd.estado).toBe('SALA');
    expect(bd.etapas.has('F05_ENTREGA')).toBe(true);
    expect(res.cuerpo.ok).toBe(true);
    expect(next).not.toHaveBeenCalled();
  });

  test('el helper devuelve null en vez de lanzar', async () => {
    bdDoble({ sala: 'FINALIZADO', fallaEn: 'FINALIZADO' });
    await expect(avanzarSiLaVelacionYaCerro(ID, { usuario: 'X', nombre: 'X' }))
      .resolves.toBeNull();
  });
});

// ── Qué cuenta como velación terminada ─────────────────────────────────────
describe('velacionFinalizada', () => {
  test.each([
    ['sala FINALIZADO',          { sala: 'FINALIZADO' },            true],
    ['residencia COMPLETADO',    { residencia: 'COMPLETADO' },      true],
    ['sala SALIDA_REGISTRADA',   { sala: 'SALIDA_REGISTRADA' },     false],
    ['sala ABIERTO',             { sala: 'ABIERTO' },               false],
    ['residencia ABIERTO',       { residencia: 'ABIERTO' },         false],
    ['sin velación',             {},                                false],
  ])('%s → %s', async (_, velacion, esperado) => {
    bdDoble(velacion);
    await expect(velacionFinalizada(ID)).resolves.toBe(esperado);
  });

  // Los dos ENUM son distintos —ENUM('ABIERTO','SALIDA_REGISTRADA','FINALIZADO')
  // en sala y ENUM('ABIERTO','COMPLETADO') en residencia—, así que preguntar
  // por el valor equivocado no da error: da cero filas y el caso se queda
  // trabado otra vez, en silencio.
  test('pregunta por el valor real del ENUM de cada tabla', async () => {
    const bd = bdDoble({ sala: 'FINALIZADO' });
    await velacionFinalizada(ID);

    const q = bd.consultas.find(c => /homenajes_sala/.test(c) && /homenajes_residencia/.test(c));
    expect(q).toMatch(/homenajes_sala[\s\S]*'FINALIZADO'/);
    expect(q).toMatch(/homenajes_residencia[\s\S]*'COMPLETADO'/);
  });
});
