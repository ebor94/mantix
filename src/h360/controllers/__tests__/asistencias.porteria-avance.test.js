// Una asistencia no sale de ASISTENCIA hacia PRESERVACION si portería no
// registró el ingreso del Ser Querido.
//
// Sin ese evento no queda registro de a qué hora llegó el Ser Querido al
// laboratorio, y una vez que el caso avanzó no hay de dónde reconstruirlo: la
// hora la sabe quien lo recibió en la portería y nadie más. Es justo lo que la
// familia pregunta.
//
// La transición ocurre por DOS puertas y las dos se cierran acá, o el control
// no sirve de nada:
//   1. cambiarEstado  — el botón «Avanzar a PRESERVACION». Responde 409 con la
//      bandera `falta_ingreso_porteria`, igual que el portón de la velación.
//   2. guardarEtapa   — al cerrar la última etapa de ASISTENCIA el caso avanza
//      solo. Ahí no se responde error: la etapa se guarda y se cierra, lo
//      único que no ocurre es el avance. Perder lo que el asistente ya
//      diligenció sería peor que no avanzar.
//
// Medido contra producción: portería empezó a registrar alrededor del 25-26 de
// noviembre de 2026 y desde entonces 29 de los últimos 36 avances a
// PRESERVACION tenían ingreso. Los 7 que este portón habría frenado son casos
// en que portería no registró —varios de madrugada, tres con conductor externo
// de otra funeraria—, no exenciones legítimas.
//
// Y no hay exención por `viene_otra_ciudad`: el Ser Querido entra físicamente
// al laboratorio venga de donde venga, y portería puede registrar vehículos de
// terceros. Eso también se prueba acá, para que nadie lo "arregle" después.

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
  cambiarEstado, guardarEtapa, tieneIngresoPorteria,
} = require('../asistencias.controller');

const ID = 512;

// El ingreso que portería registra en el caso normal.
const INGRESO = { sentido: 'INGRESO', anulado: 0 };

// ── Dobles de Express ──────────────────────────────────────────────────────
function resDoble() {
  const r = { codigo: 200, cuerpo: null };
  r.status = c => { r.codigo = c; return r };
  r.json = b => { r.cuerpo = b; return r };
  return r;
}

const reqAvance = (rol = 'asistente', estado = 'PRESERVACION') => ({
  params: { id: ID },
  body: { estado },
  user: { rol, usuario: 'ASIS1', nombre: 'Asistente Uno' },
});

// Cerrar la desinfección es lo último que hace el asistente después del
// traslado, así que esta es la etapa que en producción dispara el avance solo.
const reqEtapaF08 = (rol = 'asistente_tanatologo') => ({
  params: { id: ID },
  body: {
    etapa: 'F08_DESINFECCION',
    completar: true,
    datos: {
      vehiculo_placa: 'ABC123',
      frecuencia:     'Cada traslado',
      observaciones:  'Vehículo desinfectado al regresar',
      foto:           'data:image/jpeg;base64,xxx',
    },
  },
  user: { rol, usuario: 'ASTA1', nombre: 'Asistente Tanatólogo' },
});

/**
 * Base simulada con el estado del caso y los eventos de portería adentro.
 *
 * El estado vive en una variable y los UPDATE lo mueven, en vez de devolver
 * filas fijas por orden de llamada: lo que se prueba es justo si el estado se
 * movió o no, y con filas fijas la prueba pasaría sin probar nada.
 *
 * Los eventos de portería NO se responden como un booleano precocinado: el
 * doble aplica los filtros que la consulta DICE aplicar (`sentido = 'INGRESO'`,
 * `anulado = 0`). Así, si alguien le quita un filtro al SQL, el doble deja de
 * filtrar y las pruebas del ingreso anulado y de la salida fallan — que es
 * exactamente el error que hay que atrapar.
 */
function bdDoble({
  estado = 'ASISTENCIA',
  eventos = [],           // filas simuladas de por_eventos
  sala = null,            // null | 'ABIERTO' | 'FINALIZADO'
  residencia = null,      // null | 'ABIERTO' | 'COMPLETADO'
  etapasCerradas = ['F02_INVENTARIO_CUERPO', 'F08_DESINFECCION'],
  viene_otra_ciudad = 0,
} = {}) {
  const bd = {
    estado,
    historial: [],
    etapas: new Set(etapasCerradas),
    etapasInsertadas: [],
    consultas: [],
  };

  const caso = () => ({
    id: ID,
    estado: bd.estado,
    glpi_ticket_id: null,
    // Conductor nuestro asignado y traslado local: es el perfil de los 7 casos
    // que este portón habría frenado en producción.
    conductor_rol: 'conductor',
    tipo_traslado: 'LOCAL',
    viene_otra_ciudad,
    traslado_otra_ciudad: 0,
    destino_final_directo: 0,
    certificado_defuncion: '12345678901234',
    contrato: 'SCR-3937',
  });

  // Aplica al listado de eventos los filtros que la consulta declara.
  //
  // De quién es el evento también se decide leyendo el SQL: `asistencia_id`
  // siempre, y la lista de `$.asistencias[].id` SOLO si la consulta trae la
  // rama de JSON_TABLE. Así, si alguien le quita esa rama, las pruebas del
  // vehículo compartido fallan en vez de pasar con un doble complaciente.
  //
  // Los ids se comparan con == a propósito: en el JSON se guardan como enteros
  // (la prueba de portería muestra que ['10', 12] se normaliza a [10, 12]) y
  // por la URL llegan como string. Que el match funcione igual es parte de lo
  // que se prueba acá.
  const miraElJson = q =>
    /JSON_TABLE\(\s*e\.referencia_snapshot,\s*'\$\.asistencias\[\*\]'/.test(q);
  /* eslint-disable eqeqeq */
  const esDelCaso = (e, q) =>
    (e.asistencia_id ?? ID) == ID ||
    (miraElJson(q) && (e.asistencias || []).some(a => a.id == ID));
  /* eslint-enable eqeqeq */

  const hayEvento = q => eventos.some(e =>
    esDelCaso(e, q) &&
    (!/sentido\s*=\s*'INGRESO'/.test(q) || e.sentido === 'INGRESO') &&
    (!/anulado\s*=\s*0/.test(q)        || e.anulado === 0));

  db.query.mockImplementation(async (sql, params = []) => {
    const q = String(sql);
    bd.consultas.push(q);

    // El portón de portería. Va primero: es el único que nombra por_eventos.
    if (/por_eventos/.test(q)) return [[{ hay: hayEvento(q) ? 1 : 0 }]];

    if (/homenajes_sala/.test(q) && /FINALIZADO/.test(q))
      return [[{ hay: (sala === 'FINALIZADO' || residencia === 'COMPLETADO') ? 1 : 0 }]];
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
      bd.etapasInsertadas.push(params[1]);
      if (params[4] === 1 || /completado\)/.test(q)) bd.etapas.add(params[1]);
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

const preguntoPorPorteria = bd => bd.consultas.some(q => /por_eventos/.test(q));

beforeEach(() => {
  jest.clearAllMocks();
  // Sin base simulada no hay prueba: una que se olvide de armarla falla
  // diciendo por qué, en vez de pasar con lo que dejó la anterior.
  db.query.mockReset();
  db.query.mockImplementation(async () => {
    throw new Error('la prueba no armó la base simulada: falta bdDoble()');
  });
});

// ── Puerta 1: el botón «Avanzar a PRESERVACION» ────────────────────────────
describe('avance manual ASISTENCIA → PRESERVACION', () => {
  test('con ingreso de portería avanza', async () => {
    const bd = bdDoble({ eventos: [INGRESO] });
    const res = resDoble();

    await cambiarEstado(reqAvance(), res, jest.fn());

    expect(res.codigo).toBe(200);
    expect(bd.estado).toBe('PRESERVACION');
    expect(bd.historial.map(h => [h.desde, h.hasta])).toEqual([['ASISTENCIA', 'PRESERVACION']]);
  });

  test('sin ingreso: 409 con la bandera y el caso NO se mueve', async () => {
    const bd = bdDoble({ eventos: [] });
    const res = resDoble();
    const next = jest.fn();

    await cambiarEstado(reqAvance(), res, next);

    expect(res.codigo).toBe(409);
    expect(res.cuerpo.falta_ingreso_porteria).toBe(true);
    expect(res.cuerpo.mensaje)
      .toBe('Solo puede avanzar cuando el Ser Querido tenga ingreso registrado en portería.');
    // Lo que de verdad importa: el caso se queda donde estaba y sin historial.
    expect(bd.estado).toBe('ASISTENCIA');
    expect(bd.historial).toHaveLength(0);
    expect(next).not.toHaveBeenCalled();
  });

  // Portería anula un evento cuando lo registró mal. Dar por bueno un ingreso
  // anulado sería abrir el portón con un dato que el propio módulo desconoció.
  test('un ingreso anulado no cuenta', async () => {
    const bd = bdDoble({ eventos: [{ sentido: 'INGRESO', anulado: 1 }] });
    const res = resDoble();

    await cambiarEstado(reqAvance(), res, jest.fn());

    expect(res.codigo).toBe(409);
    expect(res.cuerpo.falta_ingreso_porteria).toBe(true);
    expect(bd.estado).toBe('ASISTENCIA');
  });

  // Una SALIDA no es un ingreso: el caso con salida registrada y sin ingreso
  // existe (portería empezó a registrar a mitad de casos vivos).
  test('una salida registrada no abre el portón', async () => {
    const bd = bdDoble({ eventos: [{ sentido: 'SALIDA', anulado: 0 }] });
    const res = resDoble();

    await cambiarEstado(reqAvance(), res, jest.fn());

    expect(res.codigo).toBe(409);
    expect(bd.estado).toBe('ASISTENCIA');
  });

  // Uno anulado y uno bueno es el caso real de un registro corregido: el bueno
  // manda.
  test('con un ingreso anulado y otro válido, avanza', async () => {
    const bd = bdDoble({ eventos: [{ sentido: 'INGRESO', anulado: 1 }, INGRESO] });
    const res = resDoble();

    await cambiarEstado(reqAvance(), res, jest.fn());

    expect(res.codigo).toBe(200);
    expect(bd.estado).toBe('PRESERVACION');
  });

  // NO hay exención por `viene_otra_ciudad`: el Ser Querido entra al
  // laboratorio venga de donde venga, y portería registra también vehículos de
  // terceros. Si alguien agrega la exención, esta prueba lo frena.
  test('el caso que viene de otra ciudad tampoco se exceptúa', async () => {
    const bd = bdDoble({ eventos: [], viene_otra_ciudad: 1, etapasCerradas: ['F02_INVENTARIO_CUERPO'] });
    const res = resDoble();

    await cambiarEstado(reqAvance(), res, jest.fn());

    expect(res.codigo).toBe(409);
    expect(res.cuerpo.falta_ingreso_porteria).toBe(true);
    expect(bd.estado).toBe('ASISTENCIA');
    // Y no alcanza a registrar la desinfección «no aplica»: el portón corta
    // antes de escribir nada en el expediente.
    expect(bd.etapasInsertadas).toHaveLength(0);
  });

  // El portón de portería va antes que el de las etapas, así que con los dos
  // pendientes se nombra portería. No esconde nada: el panel de avance pinta
  // los dos requisitos juntos, antes de que nadie apriete el botón.
  test('sin ingreso y con etapas pendientes, frena igual y no avanza', async () => {
    const bd = bdDoble({ eventos: [], etapasCerradas: [] });
    const res = resDoble();

    await cambiarEstado(reqAvance(), res, jest.fn());

    expect(res.codigo).toBe(409);
    expect(res.cuerpo.falta_ingreso_porteria).toBe(true);
    expect(bd.estado).toBe('ASISTENCIA');
  });

  // Con ingreso pero con una etapa sin cerrar sigue mandando el portón que ya
  // existía: el nuevo no afloja los requisitos de siempre.
  test('con ingreso pero con etapas pendientes, sigue frenando por las etapas', async () => {
    const bd = bdDoble({ eventos: [INGRESO], etapasCerradas: ['F02_INVENTARIO_CUERPO'] });
    const res = resDoble();

    await cambiarEstado(reqAvance(), res, jest.fn());

    expect(res.codigo).toBe(409);
    expect(res.cuerpo.etapas_pendientes).toEqual(['F08_DESINFECCION']);
    expect(res.cuerpo.falta_ingreso_porteria).toBeUndefined();
    expect(bd.estado).toBe('ASISTENCIA');
  });
});

// ── Puerta 2: el avance solo, al cerrar la última etapa de ASISTENCIA ──────
describe('cierre de la última etapa de ASISTENCIA', () => {
  test('sin ingreso: la etapa se guarda y se cierra, pero el estado NO avanza', async () => {
    const bd = bdDoble({ eventos: [], etapasCerradas: ['F02_INVENTARIO_CUERPO'] });
    const res = resDoble();
    const next = jest.fn();

    await guardarEtapa(reqEtapaF08(), res, next);

    // Lo que el asistente diligenció no se pierde: eso es lo que no puede
    // romperse por agregar el portón.
    expect(res.codigo).toBe(200);
    expect(res.cuerpo.ok).toBe(true);
    expect(bd.etapas.has('F08_DESINFECCION')).toBe(true);
    // Pero el caso se queda en ASISTENCIA, sin historial de avance.
    expect(bd.estado).toBe('ASISTENCIA');
    expect(bd.historial).toHaveLength(0);
    expect(res.cuerpo.asistencia.estado).toBe('ASISTENCIA');
    expect(next).not.toHaveBeenCalled();
  });

  test('con ingreso: cierra la etapa y el caso avanza a PRESERVACION', async () => {
    const bd = bdDoble({ eventos: [INGRESO], etapasCerradas: ['F02_INVENTARIO_CUERPO'] });
    const res = resDoble();

    await guardarEtapa(reqEtapaF08(), res, jest.fn());

    expect(res.cuerpo.ok).toBe(true);
    expect(bd.etapas.has('F08_DESINFECCION')).toBe(true);
    expect(bd.estado).toBe('PRESERVACION');
    expect(bd.historial.map(h => [h.desde, h.hasta])).toEqual([['ASISTENCIA', 'PRESERVACION']]);
    expect(res.cuerpo.asistencia.estado).toBe('PRESERVACION');
  });

  test('el ingreso anulado tampoco deja avanzar por esta puerta', async () => {
    const bd = bdDoble({
      eventos: [{ sentido: 'INGRESO', anulado: 1 }],
      etapasCerradas: ['F02_INVENTARIO_CUERPO'],
    });

    await guardarEtapa(reqEtapaF08(), resDoble(), jest.fn());

    expect(bd.etapas.has('F08_DESINFECCION')).toBe(true);
    expect(bd.estado).toBe('ASISTENCIA');
  });

  // Guardar sin cerrar no avanza nada, así que no hay nada que preguntarle a
  // portería: una consulta por guardado en la calle, con mala señal, se nota.
  test('guardar sin completar no consulta portería', async () => {
    const req = reqEtapaF08();
    req.body.completar = false;
    const bd = bdDoble({ eventos: [INGRESO], etapasCerradas: ['F02_INVENTARIO_CUERPO'] });

    await guardarEtapa(req, resDoble(), jest.fn());

    expect(preguntoPorPorteria(bd)).toBe(false);
    expect(bd.estado).toBe('ASISTENCIA');
  });
});

// ── Lo que el portón NO toca ───────────────────────────────────────────────
describe('las demás transiciones no miran portería', () => {
  // Si se preguntara en todas, un caso sin evento de portería —la mayoría, que
  // son de antes de que el módulo existiera— quedaría trabado en cualquier
  // estado, y el portón solo se pidió para salir de ASISTENCIA.
  test('PRESERVACION → ENCOFRADO avanza sin consultar por_eventos', async () => {
    const bd = bdDoble({
      estado: 'PRESERVACION',
      eventos: [],
      etapasCerradas: ['F04_TANATOPRAXIA', 'F03_INVENTARIO_RETOQUE'],
    });
    const res = resDoble();

    await cambiarEstado(reqAvance('tanatologo', 'ENCOFRADO'), res, jest.fn());

    expect(res.codigo).toBe(200);
    expect(bd.estado).toBe('ENCOFRADO');
    expect(preguntoPorPorteria(bd)).toBe(false);
  });

  test('cerrar el F-04 en PRESERVACION avanza sin consultar por_eventos', async () => {
    const bd = bdDoble({
      estado: 'PRESERVACION',
      eventos: [],
      etapasCerradas: ['F03_INVENTARIO_RETOQUE'],
    });
    const res = resDoble();

    await guardarEtapa({
      params: { id: ID },
      body: { etapa: 'F04_TANATOPRAXIA', completar: true, datos: { tecnica: 'ARTERIAL' } },
      user: { rol: 'tanatologo', usuario: 'TANA1', nombre: 'Tanatólogo Uno' },
    }, res, jest.fn());

    expect(bd.estado).toBe('ENCOFRADO');
    expect(preguntoPorPorteria(bd)).toBe(false);
  });
});

// ── El portón hermano, el de la velación, sigue igual ──────────────────────
describe('el portón de la velación hacia SALA no cambia', () => {
  test('sin velación registrada sigue respondiendo 409 falta_velacion', async () => {
    const bd = bdDoble({ estado: 'ENCUENTRO', eventos: [], etapasCerradas: ['F05_ENTREGA'] });
    const res = resDoble();

    await cambiarEstado(reqAvance('supervisora', 'SALA'), res, jest.fn());

    expect(res.codigo).toBe(409);
    expect(res.cuerpo.falta_velacion).toBe(true);
    expect(res.cuerpo.falta_ingreso_porteria).toBeUndefined();
    expect(bd.estado).toBe('ENCUENTRO');
  });

  // Y entra a SALA sin que portería tenga nada que decir: el caso puede no
  // tener ningún evento y la velación es asunto de otra tabla.
  test('con velación abierta entra a SALA y no consulta portería', async () => {
    const bd = bdDoble({
      estado: 'ENCUENTRO', eventos: [], sala: 'ABIERTO', etapasCerradas: ['F05_ENTREGA'],
    });
    const res = resDoble();

    await cambiarEstado(reqAvance('supervisora', 'SALA'), res, jest.fn());

    expect(res.codigo).toBe(200);
    expect(bd.estado).toBe('SALA');
    expect(preguntoPorPorteria(bd)).toBe(false);
  });

  test('cerrar el F-05 sin velación sigue sin avanzar a SALA', async () => {
    const bd = bdDoble({ estado: 'ENCUENTRO', eventos: [INGRESO], etapasCerradas: [] });
    const res = resDoble();

    await guardarEtapa({
      params: { id: ID },
      body: { etapa: 'F05_ENTREGA', completar: true, datos: { nombre_familiar: 'FAMILIA PEREZ' } },
      user: { rol: 'supervisora', usuario: 'SUPER1', nombre: 'Supervisora Uno' },
    }, res, jest.fn());

    expect(res.cuerpo.ok).toBe(true);
    expect(bd.estado).toBe('ENCUENTRO');
  });
});

// ── Qué cuenta como ingreso de portería ────────────────────────────────────
describe('tieneIngresoPorteria', () => {
  // El resultado va dentro del título: así la salida de Jest se lee como la
  // tabla de la regla, en vez de imprimir los objetos de cada fila.
  test.each([
    ['un ingreso válido → sí',               [INGRESO],                                     true],
    ['dos ingresos (anomalía real) → sí',    [INGRESO, INGRESO],                            true],
    ['sin ningún evento → no',               [],                                            false],
    ['solo un ingreso anulado → no',         [{ sentido: 'INGRESO', anulado: 1 }],          false],
    ['solo una salida → no',                 [{ sentido: 'SALIDA', anulado: 0 }],           false],
    ['salida válida e ingreso anulado → no', [{ sentido: 'SALIDA', anulado: 0 },
                                              { sentido: 'INGRESO', anulado: 1 }],          false],
    ['ingreso anulado y otro válido → sí',   [{ sentido: 'INGRESO', anulado: 1 }, INGRESO], true],
  ])('%s', async (_, eventos, esperado) => {
    bdDoble({ eventos });
    await expect(tieneIngresoPorteria(ID)).resolves.toBe(esperado);
  });

  // Los dos filtros son los que hacen la regla. Perder `anulado = 0` abriría el
  // portón con eventos que portería corrigió; perder `sentido = 'INGRESO'` lo
  // abriría con la salida del cortejo, que ocurre días después.
  test('la consulta filtra por sentido INGRESO y anulado = 0', async () => {
    const bd = bdDoble({ eventos: [INGRESO] });
    await tieneIngresoPorteria(ID);

    const q = bd.consultas.find(c => /por_eventos/.test(c));
    expect(q).toMatch(/sentido\s*=\s*'INGRESO'/);
    expect(q).toMatch(/anulado\s*=\s*0/);
    expect(q).toMatch(/asistencia_id\s*=\s*\?/);
  });

  // Solo lectura: el módulo de portería es ajeno y acá no se escribe en él.
  test('no escribe en por_eventos', async () => {
    const bd = bdDoble({ eventos: [INGRESO] });
    await tieneIngresoPorteria(ID);

    for (const q of bd.consultas.filter(c => /por_eventos/.test(c)))
      expect(q).not.toMatch(/INSERT|UPDATE|DELETE/i);
  });
});

// ── El vehículo que trae a varios Seres Queridos ───────────────────────────
//
// Portería puede registrar UN evento para varios Seres Queridos que llegan en
// el mismo vehículo: `asistencia_ids` admite hasta 10 (su openapi.yaml),
// `asistencia_id` guarda al PRIMERO y los demás quedan en
// `referencia_snapshot.$.asistencias[].id` (migración 010 de Portería,
// textual). Es una función deliberada de ese módulo, no un accidente.
//
// Mientras el portón mirara solo `asistencia_id`, el segundo Ser Querido del
// vehículo no podía avanzar a PRESERVACION y el aviso le pedía a portería
// registrar una llegada que portería ya había registrado: un bloqueo sin
// salida con un mensaje que manda a hacer algo que ya está hecho. Y es el peor
// momento para dejar a una familia esperando.
//
// Medido contra producción cuando se arregló: 0 de 160 ingresos no anulados
// usaban todavía la lista del JSON, así que no había casos afectados. El portón
// se había desplegado minutos antes.
describe('tieneIngresoPorteria con registro compartido', () => {
  // El id del OTRO Ser Querido que viajaba en el mismo vehículo. Queda en
  // asistencia_id porque portería lo recibió primero.
  const OTRO = 777;

  // El evento del vehículo compartido: asistencia_id es el del otro caso y el
  // de este Ser Querido solo está en la lista del JSON. Los ids van como
  // enteros, igual que los guarda portería.
  const INGRESO_COMPARTIDO = {
    sentido: 'INGRESO', anulado: 0, asistencia_id: OTRO,
    asistencias: [{ id: OTRO }, { id: ID }],
  };

  test.each([
    ['el id está en asistencia_id → sí',
      [{ sentido: 'INGRESO', anulado: 0, asistencia_id: ID }],                       true],
    ['el id está solo en la lista del JSON → sí',
      [INGRESO_COMPARTIDO],                                                          true],
    ['el id no está en ninguno de los dos → no',
      [{ sentido: 'INGRESO', anulado: 0, asistencia_id: OTRO, asistencias: [{ id: OTRO }, { id: 999 }] }],
                                                                                     false],
    ['el evento compartido está anulado → no',
      [{ ...INGRESO_COMPARTIDO, anulado: 1 }],                                       false],
    ['el evento compartido es una SALIDA → no',
      [{ ...INGRESO_COMPARTIDO, sentido: 'SALIDA' }],                                false],
    ['referencia_snapshot NULL (sin lista) y el id en asistencia_id → sí',
      [{ sentido: 'INGRESO', anulado: 0, asistencia_id: ID, asistencias: null }],    true],
    ['referencia_snapshot NULL y el id en otro caso → no',
      [{ sentido: 'INGRESO', anulado: 0, asistencia_id: OTRO, asistencias: null }],  false],
    ['compartido anulado + propio válido → sí',
      [{ ...INGRESO_COMPARTIDO, anulado: 1 },
       { sentido: 'INGRESO', anulado: 0, asistencia_id: ID }],                       true],
  ])('%s', async (_, eventos, esperado) => {
    bdDoble({ eventos });
    await expect(tieneIngresoPorteria(ID)).resolves.toBe(esperado);
  });

  // El id llega por la URL como string y en el JSON está guardado como entero:
  // el match tiene que funcionar igual con las dos formas.
  test('el id como string reconoce el entero del JSON', async () => {
    bdDoble({ eventos: [INGRESO_COMPARTIDO] });
    await expect(tieneIngresoPorteria(String(ID))).resolves.toBe(true);
  });

  // La rama del JSON tiene que estar en el SQL, con el id parametrizado en los
  // dos lugares y nunca interpolado: el id viene de la URL.
  test('la consulta trae la rama de JSON_TABLE y el id va parametrizado', async () => {
    const bd = bdDoble({ eventos: [INGRESO_COMPARTIDO] });
    await tieneIngresoPorteria(ID);

    const q = bd.consultas.find(c => /por_eventos/.test(c));
    expect(q).toMatch(/e\.asistencia_id\s*=\s*\?/);
    expect(q).toMatch(/JSON_TABLE\(e\.referencia_snapshot, '\$\.asistencias\[\*\]'/);
    expect(q).toMatch(/COLUMNS \(asistencia_id BIGINT PATH '\$\.id'\)/);
    expect(q).toMatch(/ja\.asistencia_id\s*=\s*\?/);
    // JSON_CONTAINS no: con snapshot NULL o sin la clave `asistencias` devuelve
    // NULL en vez de 0, y su CAST(? AS JSON) revienta con un id no numérico.
    expect(q).not.toMatch(/JSON_CONTAINS/);
    // Y el id nunca va pegado al texto de la consulta.
    expect(q).not.toMatch(new RegExp(String(ID)));
    expect(db.query.mock.calls.find(([c]) => /por_eventos/.test(c))[1]).toEqual([ID, ID]);

    // Ampliar el WHERE no puede haber costado los dos filtros de la regla.
    expect(q).toMatch(/e\.sentido\s*=\s*'INGRESO'/);
    expect(q).toMatch(/e\.anulado\s*=\s*0/);
  });

  // Las dos puertas tienen que decir lo mismo que el renglón del F-01, o se
  // cambia un bloqueo por otro: la pantalla diría «falta el ingreso» sobre un
  // caso que el backend sí deja pasar.
  test('puerta 1: el botón avanza con el ingreso que viene por el JSON', async () => {
    const bd = bdDoble({ eventos: [INGRESO_COMPARTIDO] });
    const res = resDoble();

    await cambiarEstado(reqAvance(), res, jest.fn());

    expect(res.codigo).toBe(200);
    expect(res.cuerpo.falta_ingreso_porteria).toBeUndefined();
    expect(bd.estado).toBe('PRESERVACION');
  });

  test('puerta 2: cerrar la última etapa avanza con el ingreso del JSON', async () => {
    const bd = bdDoble({ eventos: [INGRESO_COMPARTIDO], etapasCerradas: ['F02_INVENTARIO_CUERPO'] });
    const res = resDoble();

    await guardarEtapa(reqEtapaF08(), res, jest.fn());

    expect(res.cuerpo.ok).toBe(true);
    expect(bd.estado).toBe('PRESERVACION');
  });

  // Y el bloqueo sigue en pie para el caso que de verdad no tiene ingreso: el
  // arreglo no podía volverse un colador que abra el portón con el evento de
  // otro Ser Querido.
  test('un evento compartido de OTROS dos casos no abre este portón', async () => {
    const bd = bdDoble({
      eventos: [{ sentido: 'INGRESO', anulado: 0, asistencia_id: OTRO, asistencias: [{ id: OTRO }, { id: 888 }] }],
    });
    const res = resDoble();

    await cambiarEstado(reqAvance(), res, jest.fn());

    expect(res.codigo).toBe(409);
    expect(res.cuerpo.falta_ingreso_porteria).toBe(true);
    expect(bd.estado).toBe('ASISTENCIA');
  });
});
