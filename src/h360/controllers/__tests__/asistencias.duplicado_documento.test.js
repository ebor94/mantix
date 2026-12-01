// Un documento, un caso vivo: no se puede crear una asistencia si ya hay otra
// viva con el mismo documento del Ser Querido.
//
// Pasó con el documento 31856441 (GLORIA CONSUELO ORTIZ): quedaron dos casos
// abiertos a la vez —el 538 en ASISTENCIA y el 544 en APROBACION—, cada equipo
// trabajó el suyo y la familia terminó con dos expedientes del mismo servicio.
//
// Lo que tiene que quedar clavado:
//  · DESISTIDO y RECHAZADO no bloquean: desistir el caso creado por error y
//    volver a crear es la salida que ya usan (tres de los cuatro documentos
//    repetidos de producción se limpiaron así). Si esta regla los bloqueara,
//    ese flujo quedaría sin salida.
//  · CERRADO sí bloquea: un Ser Querido muere una sola vez.
//  · «31.856.441», «31856441 » y «31856441» son el mismo documento. Se guarda
//    crudo, así que la comparación tiene que normalizar a los dos lados.
//  · Documento vacío no bloquea: la columna es nullable y hay filas vacías; la
//    regla es «no dos casos con el MISMO documento», no «exigir documento».
//  · Cuando bloquea, no se gasta un consecutivo H360 ni se hace el INSERT.

jest.mock('../../config/db', () => ({ query: jest.fn(), getConnection: jest.fn() }));
jest.mock('../../services/ldap.service', () => ({ buscarUsuarioPorSam: jest.fn() }));
jest.mock('../../services/glpi.service', () => ({ crearTicket: jest.fn() }));
jest.mock('../../services/googleChat.service', () => ({ enviarOperaciones: jest.fn() }));
jest.mock('../../services/asignacionExterna.service', () => ({
  notificarAsignacion: jest.fn(),
  enviarOrdenPorCierreF02: jest.fn(),
}));

const db = require('../../config/db');
const glpi = require('../../services/glpi.service');
const gchat = require('../../services/googleChat.service');
const { notificarAsignacion } = require('../../services/asignacionExterna.service');
const {
  crear, normalizarDocumento, ESTADOS_QUE_LIBERAN_DOCUMENTO,
} = require('../asistencias.controller');

function resFalso() {
  const res = {
    codigo: 200,
    cuerpo: undefined,
    status(c) { this.codigo = c; return this },
    json(b)   { this.cuerpo = b; return this },
  };
  return res;
}

// Lo mínimo que el F-01 exige para llegar hasta el INSERT: sin tipo de traslado
// la validación anterior responde 400 y nunca se llega a la regla que se prueba.
function peticion(identificacion) {
  return {
    user: { usuario: 'EORTEGA', nombre: 'Edwin Ortega' },
    body: {
      nombre_ser_querido: 'gloria consuelo ortiz',
      identificacion,
      nombre_contacto: 'HIJA',
      telefono_contacto: '3000000000',
      lugar_asistencia: 'CLINICA',
      tipo_traslado: 'LOCAL',
      causa_fallecimiento: 'no_violenta',
      categoria_sanitaria: '1',
    },
  };
}

// Las filas de producción que importan. El 538 y el 544 son los dos casos vivos
// del mismo documento; los demás son documentos ya limpiados a punta de desistir.
const CASO_VIVO = {
  id: 538, codigo: 'H360-2026-0538', estado: 'ASISTENCIA',
  nombre_ser_querido: 'GLORIA CONSUELO ORTIZ', identificacion: '31856441',
};
const TABLA_BASE = [
  CASO_VIVO,
  { id: 440, codigo: 'H360-2026-0440', estado: 'DESISTIDO', nombre_ser_querido: 'OTRO', identificacion: '27633575' },
  { id: 1,   codigo: 'H360-2026-0001', estado: 'CERRADO',   nombre_ser_querido: 'SIN DOCUMENTO', identificacion: '' },
];

// Emula lo que hace la consulta en MySQL, con los parámetros que el controlador
// le pasa de verdad: excluye los estados que liberan el documento y compara el
// documento normalizado a los dos lados.
function filasQueDevolveriaMysql(tabla, params) {
  const estadosExcluidos = params.slice(0, params.length - 1);
  const documento = params[params.length - 1];
  return tabla
    .filter(r => !estadosExcluidos.includes(r.estado))
    .filter(r => normalizarDocumento(r.identificacion) === documento)
    .sort((a, b) => b.id - a.id)
    .slice(0, 1)
    // El SELECT trae solo estas cuatro columnas: son las que la pantalla
    // necesita para mandar a la persona al caso que ya existe.
    .map(({ id, codigo, estado, nombre_ser_querido }) => ({ id, codigo, estado, nombre_ser_querido }));
}

// Guarda lo que se le preguntó a la base, para poder afirmar que al bloquear no
// se generó código ni se insertó nada.
let consultas;

function montarBase(tabla = TABLA_BASE) {
  consultas = [];
  db.query.mockImplementation(async (sql, params = []) => {
    consultas.push({ sql, params });
    if (sql.includes('REGEXP_REPLACE'))         return [filasQueDevolveriaMysql(tabla, params)];
    if (sql.includes('SUBSTRING_INDEX'))        return [[{ maxNum: 544 }]];
    if (sql.includes('INSERT INTO asistencias')) return [{ insertId: 601 }];
    if (sql.includes('asistencia_historial'))   return [{ affectedRows: 1 }];
    if (sql.includes('SELECT * FROM asistencias')) return [[{ id: 601, codigo: 'H360-2026-0545' }]];
    return [[]];
  });
}

const sqlDeLaComprobacion = () => consultas.find(c => c.sql.includes('REGEXP_REPLACE'));
const seGeneroCodigo      = () => consultas.some(c => c.sql.includes('SUBSTRING_INDEX'));
const seInserto           = () => consultas.some(c => c.sql.includes('INSERT INTO asistencias'));

beforeEach(() => {
  db.query.mockReset();
  glpi.crearTicket.mockReset().mockResolvedValue(null);
  gchat.enviarOperaciones.mockReset().mockResolvedValue(undefined);
  notificarAsignacion.mockReset().mockResolvedValue(null);
  montarBase();
});

describe('bloquea el duplicado', () => {
  test('con un caso vivo del mismo documento responde 409 y no crea nada', async () => {
    const res = resFalso();
    await crear(peticion('31856441'), res, e => { throw e });

    expect(res.codigo).toBe(409);
    expect(res.cuerpo.campo).toBe('identificacion');
    // Lo importante operativamente: no se quemó un consecutivo H360 ni quedó
    // una fila a medio crear.
    expect(seGeneroCodigo()).toBe(false);
    expect(seInserto()).toBe(false);
    expect(consultas).toHaveLength(1);
  });

  // Sin esto la pantalla solo puede decir «ya existe» y deja a la persona
  // buscando el caso a mano en el listado.
  test('el 409 dice cuál es el caso que ya existe', async () => {
    const res = resFalso();
    await crear(peticion('31856441'), res, e => { throw e });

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

  // Un Ser Querido muere una sola vez: un segundo caso sobre un documento ya
  // cerrado es un duplicado, no un servicio nuevo.
  test('CERRADO también bloquea', async () => {
    montarBase([{ ...CASO_VIVO, id: 538, estado: 'CERRADO' }]);
    const res = resFalso();
    await crear(peticion('31856441'), res, e => { throw e });

    expect(res.codigo).toBe(409);
    expect(res.cuerpo.asistencia.estado).toBe('CERRADO');
    expect(seInserto()).toBe(false);
  });

  // El estado en que quedaron los dos casos de producción. Ninguno de los dos
  // debería haber podido crearse con el otro vivo.
  test.each(['NUEVO', 'ASISTENCIA', 'PRESERVACION', 'ENCOFRADO', 'ENCUENTRO', 'SALA', 'APROBACION', 'CERRADO'])(
    'un caso en %s ocupa el documento', async (estado) => {
      montarBase([{ ...CASO_VIVO, estado }]);
      const res = resFalso();
      await crear(peticion('31856441'), res, e => { throw e });

      expect(res.codigo).toBe(409);
    });
});

describe('el mismo documento escrito distinto es el mismo documento', () => {
  // Se guarda crudo, sin normalizar, así que «31.856.441» entraría sin
  // tropezar con «31856441» si la comparación no limpiara los separadores.
  test.each(['31.856.441', '31856441 ', ' 31856441', '31-856-441', '31 856 441'])(
    '%p choca con el caso vivo 31856441', async (escrito) => {
      const res = resFalso();
      await crear(peticion(escrito), res, e => { throw e });

      expect(res.codigo).toBe(409);
      expect(res.cuerpo.asistencia.id).toBe(538);
    });

  test('a la base se le manda el documento ya normalizado', async () => {
    const res = resFalso();
    await crear(peticion('31.856.441'), res, e => { throw e });

    const { params } = sqlDeLaComprobacion();
    expect(params[params.length - 1]).toBe('31856441');
    expect(res.codigo).toBe(409);
  });

  // Documentos distintos que solo se parecen no deben bloquearse entre sí.
  test('otro documento no choca', async () => {
    const res = resFalso();
    await crear(peticion('318564410'), res, e => { throw e });

    expect(res.codigo).toBe(201);
  });
});

describe('deja crear cuando el caso anterior ya salió del flujo', () => {
  // Es la salida que ya usan: el duplicado se creó por error, se desiste el
  // viejo y se vuelve a crear. Tres de los cuatro documentos repetidos de
  // producción se limpiaron así.
  test.each(ESTADOS_QUE_LIBERAN_DOCUMENTO)('el anterior en %s no bloquea', async (estado) => {
    montarBase([{ ...CASO_VIVO, estado }]);
    const res = resFalso();
    await crear(peticion('31856441'), res, e => { throw e });

    expect(res.codigo).toBe(201);
    expect(seInserto()).toBe(true);
  });

  test('los estados que liberan el documento son DESISTIDO y RECHAZADO', () => {
    expect(ESTADOS_QUE_LIBERAN_DOCUMENTO).toEqual(['DESISTIDO', 'RECHAZADO']);
    expect(ESTADOS_QUE_LIBERAN_DOCUMENTO).not.toContain('CERRADO');
  });
});

describe('sin documento no hay nada que comparar', () => {
  // La columna es nullable y en producción hay una fila con cadena vacía. Si el
  // vacío bloqueara, el primer caso sin documento dejaría a todos los demás sin
  // poder crearse.
  test.each([undefined, null, '', '   ', '.-/'])('documento %p no bloquea ni consulta duplicados', async (documento) => {
    const res = resFalso();
    await crear(peticion(documento), res, e => { throw e });

    expect(res.codigo).toBe(201);
    expect(sqlDeLaComprobacion()).toBeUndefined();
  });
});

describe('la consulta de duplicados', () => {
  // Emular MySQL en las pruebas de arriba no sirve de nada si el SQL real dejó
  // de normalizar o de excluir estados. Esto fija su forma.
  test('normaliza el documento guardado y excluye los estados que lo liberan', async () => {
    await crear(peticion('31856441'), resFalso(), e => { throw e });

    const { sql, params } = sqlDeLaComprobacion();
    expect(sql).toContain('REGEXP_REPLACE');
    expect(sql).toContain('estado NOT IN');
    expect(sql).toContain('LIMIT 1');
    // COALESCE: la columna es nullable y NULL = '31856441' no es falso, es NULL.
    expect(sql).toContain('COALESCE(identificacion');
    expect(params).toEqual(['DESISTIDO', 'RECHAZADO', '31856441']);
  });

  // Va antes del bucle del código para no dejar huecos en la numeración que la
  // familia ve en los documentos.
  test('se comprueba antes de generar el código', async () => {
    await crear(peticion('999999'), resFalso(), e => { throw e });

    const orden = consultas.map(c =>
      c.sql.includes('REGEXP_REPLACE') ? 'duplicado'
        : c.sql.includes('SUBSTRING_INDEX') ? 'codigo'
          : c.sql.includes('INSERT INTO asistencias') ? 'insert' : 'otra');
    expect(orden.indexOf('duplicado')).toBeLessThan(orden.indexOf('codigo'));
    expect(orden.indexOf('duplicado')).toBeLessThan(orden.indexOf('insert'));
  });
});

describe('el camino feliz sigue creando', () => {
  test('documento libre: 201 con la asistencia creada', async () => {
    const res = resFalso();
    await crear(peticion('1090123456'), res, e => { throw e });

    expect(res.codigo).toBe(201);
    expect(res.cuerpo.id).toBe(601);
    expect(seGeneroCodigo()).toBe(true);
    expect(seInserto()).toBe(true);
  });
});

describe('normalizarDocumento', () => {
  test.each([
    ['31.856.441', '31856441'],
    ['  31856441  ', '31856441'],
    ['ce-1234', 'CE1234'],
    [null, ''],
    [undefined, ''],
    ['   ', ''],
  ])('%p → %p', (entrada, esperado) => {
    expect(normalizarDocumento(entrada)).toBe(esperado);
  });
});
