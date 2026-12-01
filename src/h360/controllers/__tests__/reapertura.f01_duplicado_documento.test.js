// Un documento, un caso vivo — segunda puerta: la edición del F-01 tras una
// reapertura con token.
//
// Cerrar la creación no alcanzaba. Con un token de reapertura se podía entrar al
// F-01 de un caso existente, cambiarle la identificación y dejarla igual a la de
// otro caso vivo: el duplicado que no se pudo crear de frente entraba por acá.
//
// Lo que tiene que quedar clavado:
//  · Guardar el F-01 SIN cambiar el documento no choca consigo mismo. Es lo
//    primero que se rompe si se copia la regla de la creación tal cual: la
//    pantalla manda todos los campos del F-01 en cada guardado, así que sin el
//    `id <> ?` nadie podría corregir ni una coma de un caso que ya tiene
//    documento. Esta es LA prueba.
//  · Poner el documento de otro caso vivo responde 409 y no escribe nada.
//  · DESISTIDO y RECHAZADO no bloquean: desistir el caso creado por error sigue
//    siendo la salida legítima, igual que al crear.
//  · «31.856.441», «31856441 » y «31856441» son el mismo documento: se guarda
//    crudo, así que la comparación normaliza a los dos lados.
//  · Documento vacío o nulo no bloquea ni consulta: la columna es nullable.
//  · El 409 dice cuál es el caso que ya existe, con la misma forma que la
//    creación, para que la pantalla reuse el mismo manejo.
//
// La regla (normalizarDocumento y ESTADOS_QUE_LIBERAN_DOCUMENTO) se importa de
// asistencias.controller, igual que el controlador: si alguien la cambia allá,
// estas pruebas se mueven con ella en vez de tapar la desincronización.

jest.mock('../../config/db', () => ({ query: jest.fn(), getConnection: jest.fn() }));
jest.mock('../../services/ldap.service', () => ({ buscarUsuarioPorSam: jest.fn() }));
jest.mock('../../services/glpi.service', () => ({ crearTicket: jest.fn(), notificarTransicion: jest.fn() }));
jest.mock('../../services/googleChat.service', () => ({ enviar: jest.fn(), enviarOperaciones: jest.fn() }));
jest.mock('../../services/asignacionExterna.service', () => ({
  notificarAsignacion: jest.fn(),
  enviarOrdenPorCierreF02: jest.fn(),
}));

const db = require('../../config/db');
const { notificarAsignacion } = require('../../services/asignacionExterna.service');
const { normalizarDocumento, ESTADOS_QUE_LIBERAN_DOCUMENTO } = require('../asistencias.controller');
const { actualizarF01 } = require('../reapertura.controller');

function resFalso() {
  const res = {
    codigo: 200,
    cuerpo: undefined,
    status(c) { this.codigo = c; return this },
    json(b)   { this.cuerpo = b; return this },
  };
  return res;
}

// El caso que se está editando. Es el 544, uno de los dos expedientes que
// quedaron vivos en producción sobre el mismo Ser Querido; acá entra con su
// propio documento ya guardado, que es la situación en la que el choque contra
// uno mismo se nota.
const ID_EDITADO = '544';
const CASO_EDITADO = {
  id: 544, codigo: 'H360-2026-0544', estado: 'APROBACION',
  nombre_ser_querido: 'GLORIA CONSUELO ORTIZ', identificacion: '1090123456',
  conductor_id: null, tipo_traslado: 'LOCAL', orden_servicio_at: null,
  viene_otra_ciudad: 0, ciudad_destino: null,
};
// El otro caso vivo, el que ocupa el documento 31856441.
const CASO_VIVO = {
  id: 538, codigo: 'H360-2026-0538', estado: 'ASISTENCIA',
  nombre_ser_querido: 'GLORIA CONSUELO ORTIZ', identificacion: '31856441',
};
const TABLA_BASE = [
  CASO_EDITADO,
  CASO_VIVO,
  { id: 440, codigo: 'H360-2026-0440', estado: 'DESISTIDO', nombre_ser_querido: 'OTRO', identificacion: '27633575' },
  { id: 1,   codigo: 'H360-2026-0001', estado: 'CERRADO',   nombre_ser_querido: 'SIN DOCUMENTO', identificacion: '' },
];

// Emula lo que devolvería MySQL con los parámetros que el controlador le pasa de
// verdad: excluye los estados que liberan el documento, excluye el propio caso y
// compara el documento normalizado a los dos lados.
function filasQueDevolveriaMysql(tabla, params) {
  const estadosExcluidos = params.slice(0, params.length - 2);
  const idPropio  = params[params.length - 2];
  const documento = params[params.length - 1];
  return tabla
    .filter(r => !estadosExcluidos.includes(r.estado))
    // `id <> ?`: el id llega de la URL como texto, así que se compara como texto.
    .filter(r => String(r.id) !== String(idPropio))
    .filter(r => normalizarDocumento(r.identificacion) === documento)
    .sort((a, b) => b.id - a.id)
    .slice(0, 1)
    // El SELECT trae solo estas cuatro columnas: son las que la pantalla necesita
    // para mandar a la persona al caso que ya existe.
    .map(({ id, codigo, estado, nombre_ser_querido }) => ({ id, codigo, estado, nombre_ser_querido }));
}

// Lo que se le preguntó a la base, para poder afirmar que al bloquear no se
// escribió nada y que la comprobación se hizo (o no) cuando corresponde.
let consultas;

function montarBase(tabla = TABLA_BASE, previa = CASO_EDITADO) {
  consultas = [];
  db.query.mockImplementation(async (sql, params = []) => {
    consultas.push({ sql, params });
    if (sql.includes('REGEXP_REPLACE'))            return [filasQueDevolveriaMysql(tabla, params)];
    if (sql.includes('reapertura_tokens'))         return [[{ id: 7 }]];
    if (sql.includes('UPDATE asistencias'))        return [{ affectedRows: 1 }];
    if (sql.includes('SELECT * FROM asistencias')) return [[previa]];
    return [[]];
  });
}

const sqlDeLaComprobacion = () => consultas.find(c => c.sql.includes('REGEXP_REPLACE'));
const seGuardo            = () => consultas.some(c => c.sql.includes('UPDATE asistencias'));

// El F-01 tal como lo manda la pantalla tras la reapertura: todos los campos en
// cada guardado, no solo los que cambiaron. De ahí viene el riesgo de chocar
// contra uno mismo.
function peticion(identificacion) {
  return {
    params: { id: ID_EDITADO },
    user: { usuario: 'EORTEGA', nombre: 'Edwin Ortega', rol: 'asesor' },
    body: {
      reapertura_token_id: 7,
      nombre_ser_querido: 'gloria consuelo ortiz',
      identificacion,
      contrato: '',
      certificado_defuncion: '',
      causa_fallecimiento: 'no_violenta',
      categoria_sanitaria: '1',
      lugar_asistencia: 'CLINICA',
      nombre_contacto: 'HIJA',
      telefono_contacto: '3000000000',
      conductor: '',
      traslado_otra_ciudad: false,
      destino_final_directo: false,
      viene_otra_ciudad: false,
      tipo_traslado: 'LOCAL',
      ciudad_destino: '',
      fecha_hora_encuentro: '',
    },
  };
}

beforeEach(() => {
  db.query.mockReset();
  notificarAsignacion.mockReset().mockResolvedValue(null);
  montarBase();
});

describe('guardar sin cambiar el documento no choca consigo mismo', () => {
  // LA prueba de esta puerta. Si esto falla, nadie puede guardar nada del F-01
  // de un caso que ya tiene documento: la reapertura queda inservible y quien
  // está al teléfono con la familia no puede corregir ni un teléfono.
  test('reenviar el mismo documento guarda y no responde 409', async () => {
    const res = resFalso();
    await actualizarF01(peticion('1090123456'), res, e => { throw e });

    expect(res.codigo).toBe(200);
    expect(res.cuerpo.ok).toBe(true);
    expect(seGuardo()).toBe(true);
  });

  // Se guarda crudo: el mismo documento puede volver escrito con puntos o con
  // espacios (lo reescribe quien edita) y sigue siendo el mismo documento.
  test.each(['1090123456', '1.090.123.456', ' 1090123456 ', '1090-123-456'])(
    '%p es el documento que ya tenía: no consulta duplicados ni bloquea', async (escrito) => {
      const res = resFalso();
      await actualizarF01(peticion(escrito), res, e => { throw e });

      expect(res.codigo).toBe(200);
      // No hace falta ni preguntarle a la base: el documento no cambió.
      expect(sqlDeLaComprobacion()).toBeUndefined();
      expect(seGuardo()).toBe(true);
    });

  // El cinturón además del tirante: aunque alguien quite el atajo de arriba, la
  // consulta tampoco puede devolver el propio caso. Se corre el emulador de
  // MySQL con los parámetros REALES que armó el controlador contra una tabla
  // donde el único dueño de ese documento es el propio caso.
  test('con los parámetros reales, la fila del propio caso queda fuera', async () => {
    await actualizarF01(peticion('999888777'), resFalso(), e => { throw e });
    const { params } = sqlDeLaComprobacion();

    const soloElPropio = [{ ...CASO_EDITADO, identificacion: '999888777' }];
    expect(filasQueDevolveriaMysql(soloElPropio, params)).toEqual([]);
  });
});

describe('bloquea cuando el documento es de otro caso vivo', () => {
  test('responde 409 y no escribe nada', async () => {
    const res = resFalso();
    await actualizarF01(peticion('31856441'), res, e => { throw e });

    expect(res.codigo).toBe(409);
    expect(res.cuerpo.campo).toBe('identificacion');
    // Lo operativo: el caso no queda con el documento del otro.
    expect(seGuardo()).toBe(false);
  });

  // Sin esto la pantalla solo puede decir «ya existe» y deja a la persona
  // buscando el caso a mano en el listado.
  test('el 409 dice cuál es el caso que ya existe', async () => {
    const res = resFalso();
    await actualizarF01(peticion('31856441'), res, e => { throw e });

    expect(res.cuerpo.asistencia).toEqual({
      id: 538,
      codigo: 'H360-2026-0538',
      estado: 'ASISTENCIA',
      nombre_ser_querido: 'GLORIA CONSUELO ORTIZ',
    });
    expect(res.cuerpo.mensaje).toContain('31856441');
    expect(res.cuerpo.mensaje).toContain('H360-2026-0538');
    expect(res.cuerpo.mensaje).toContain('ASISTENCIA');
    expect(res.cuerpo.mensaje).toContain('GLORIA CONSUELO ORTIZ');
  });

  // Un Ser Querido muere una sola vez: pasarle a este caso el documento de uno
  // ya cerrado es un duplicado, no un servicio nuevo.
  test('CERRADO también bloquea', async () => {
    montarBase([CASO_EDITADO, { ...CASO_VIVO, estado: 'CERRADO' }]);
    const res = resFalso();
    await actualizarF01(peticion('31856441'), res, e => { throw e });

    expect(res.codigo).toBe(409);
    expect(res.cuerpo.asistencia.estado).toBe('CERRADO');
    expect(seGuardo()).toBe(false);
  });

  test.each(['NUEVO', 'ASISTENCIA', 'PRESERVACION', 'ENCOFRADO', 'ENCUENTRO', 'SALA', 'APROBACION', 'CERRADO'])(
    'un caso en %s ocupa el documento', async (estado) => {
      montarBase([CASO_EDITADO, { ...CASO_VIVO, estado }]);
      const res = resFalso();
      await actualizarF01(peticion('31856441'), res, e => { throw e });

      expect(res.codigo).toBe(409);
    });
});

describe('el mismo documento escrito distinto es el mismo documento', () => {
  // Se guarda crudo, así que «31.856.441» entraría sin tropezar con el
  // «31856441» del otro caso si la comparación no limpiara los separadores.
  test.each(['31.856.441', '31856441 ', ' 31856441', '31-856-441', '31 856 441'])(
    '%p choca con el caso vivo 31856441', async (escrito) => {
      const res = resFalso();
      await actualizarF01(peticion(escrito), res, e => { throw e });

      expect(res.codigo).toBe(409);
      expect(res.cuerpo.asistencia.id).toBe(538);
    });

  test('a la base se le manda el documento ya normalizado', async () => {
    const res = resFalso();
    await actualizarF01(peticion('31.856.441'), res, e => { throw e });

    const { params } = sqlDeLaComprobacion();
    expect(params[params.length - 1]).toBe('31856441');
    expect(res.codigo).toBe(409);
  });

  // Documentos distintos que solo se parecen no deben bloquearse entre sí.
  test('otro documento no choca', async () => {
    const res = resFalso();
    await actualizarF01(peticion('318564410'), res, e => { throw e });

    expect(res.codigo).toBe(200);
    expect(seGuardo()).toBe(true);
  });
});

describe('deja guardar cuando el otro caso ya salió del flujo', () => {
  // Misma salida que al crear: el duplicado se creó por error, se desiste el
  // viejo y el documento queda libre para el que sí vale.
  test.each(ESTADOS_QUE_LIBERAN_DOCUMENTO)('el otro en %s no bloquea', async (estado) => {
    montarBase([CASO_EDITADO, { ...CASO_VIVO, estado }]);
    const res = resFalso();
    await actualizarF01(peticion('31856441'), res, e => { throw e });

    expect(res.codigo).toBe(200);
    expect(res.cuerpo.ok).toBe(true);
    expect(seGuardo()).toBe(true);
  });
});

describe('sin documento no hay nada que comparar', () => {
  // La columna es nullable y en producción hay una fila con cadena vacía. Si el
  // vacío bloqueara, vaciar el documento de un caso sería imposible en cuanto
  // existiera otro sin documento.
  test.each([null, '', '   ', '.-/'])('documento %p no bloquea ni consulta duplicados', async (documento) => {
    const res = resFalso();
    await actualizarF01(peticion(documento), res, e => { throw e });

    expect(res.codigo).toBe(200);
    expect(sqlDeLaComprobacion()).toBeUndefined();
    expect(seGuardo()).toBe(true);
  });

  // Si la pantalla no manda el campo, no se toca el documento y no hay nada que
  // comprobar: un PATCH que no habla de la identificación no puede fallar por ella.
  test('si no viene el campo, no se consulta', async () => {
    const req = peticion('31856441');
    delete req.body.identificacion;
    const res = resFalso();
    await actualizarF01(req, res, e => { throw e });

    expect(res.codigo).toBe(200);
    expect(sqlDeLaComprobacion()).toBeUndefined();
  });
});

describe('la consulta de duplicados', () => {
  // Emular MySQL arriba no sirve de nada si el SQL real dejó de excluir el
  // propio caso o de normalizar. Esto fija su forma.
  test('excluye el propio id, normaliza el documento y excluye los estados que lo liberan', async () => {
    await actualizarF01(peticion('999888777'), resFalso(), e => { throw e });

    const { sql, params } = sqlDeLaComprobacion();
    // Lo que diferencia esta puerta de la creación. Sin esto, guardar el F-01
    // sin cambiar el documento chocaría consigo mismo.
    expect(sql).toContain('id <> ?');
    expect(sql).toContain('REGEXP_REPLACE');
    expect(sql).toContain('estado NOT IN');
    expect(sql).toContain('LIMIT 1');
    // COALESCE: la columna es nullable y NULL = '999888777' no es falso, es NULL.
    expect(sql).toContain('COALESCE(identificacion');
    expect(params).toEqual(['DESISTIDO', 'RECHAZADO', ID_EDITADO, '999888777']);
  });

  // El id que se excluye es el de la URL, el del caso que se está editando. Si
  // se colara otro (p. ej. el que venga en el body), la regla dejaría pasar el
  // duplicado justo en el caso que tiene que bloquear.
  test('el id excluido es el de la URL', async () => {
    const req = peticion('999888777');
    req.body.id = 538;   // intento de mandar otro id por el cuerpo
    await actualizarF01(req, resFalso(), e => { throw e });

    const { params } = sqlDeLaComprobacion();
    expect(params[params.length - 2]).toBe(ID_EDITADO);
  });
});
