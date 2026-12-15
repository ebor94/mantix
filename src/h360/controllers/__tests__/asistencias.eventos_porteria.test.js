// F-90: el registro de portería del caso COMPLETO — todos los movimientos que
// portería anotó para el Ser Querido, entrando y saliendo, con cuándo, con qué
// placa, quién conducía, a qué destino y quién lo registró.
//
// Lo que tiene que quedar clavado, y la regresión que importa primero: que NO
// haya filtro de `sentido`. El bloque filtraba `sentido = 'SALIDA'` y eso
// escondía los 23 eventos de motivo TRASLADO_SERES_QUERIDOS que portería
// registró como INGRESO. En la asistencia 599 (H360-2026-0556) el F-90 mostraba
// la salida de la recogida y no el traslado al destino final, que lo hizo un
// proveedor y es justo lo que la familia pregunta.
//
// La segunda regresión, de la misma familia: que el match reconozca los
// eventos que portería ata por `exequia_id` dejando `asistencia_id` en NULL.
// Medido, 181 de los 183 eventos de motivo EXEQUIAS están así y no se veían
// NUNCA desde el F-90 —los movimientos del vehículo del sepelio, lo más
// pertinente de la pestaña—. Y, pegado a eso, lo más delicado: que ampliar el
// F-90 NO haya ampliado de paso el portón de PRESERVACION ni el renglón del
// F-01, que comparten el fragmento base. Un INGRESO de exequia es el carro
// fúnebre volviendo del cementerio, no el Ser Querido llegando al laboratorio.
//
// Y lo que ya estaba y sigue valiendo: que es una lista en el orden en que los
// movimientos ocurrieron, que la hora no se corra al salir (el pool no usa
// dateStrings y un DATETIME suelto se serializa en UTC), que un evento anulado
// no se muestre, que un caso sin eventos no sea un error, que el destino viaje
// cuando el evento lo trae, y que LDAP —lento, caído o sin el usuario— no
// tumbe la pantalla ni se consulte dos veces por el mismo portero.

jest.mock('../../config/db', () => ({ query: jest.fn(), getConnection: jest.fn() }));
jest.mock('../../services/ldap.service', () => ({ buscarUsuarioPorSam: jest.fn() }));

const db = require('../../config/db');
const { buscarUsuarioPorSam } = require('../../services/ldap.service');
const { eventosPorteria, CACHE_NOMBRES_PORTERIA } = require('../asistencias.controller');

function resFalso() {
  const res = {
    codigo: 200,
    cuerpo: undefined,
    status(c) { this.codigo = c; return this },
    json(b)   { this.cuerpo = b; return this },
  };
  return res;
}

// Una fila como la devuelve la consulta: la fecha ya viene formateada por
// DATE_FORMAT y `destino` ya salió de JSON_UNQUOTE(JSON_EXTRACT(...)). Los
// valores por defecto son los del evento más común —una recogida de salida, sin
// destino en el snapshot: medido, SERES_QUERIDOS no lo trae en ninguno de sus
// 161 eventos—.
function evento(extra = {}) {
  return {
    registrado_at:    '2026-11-30 14:30',
    registrado_por:   'LBAUTISTA',
    sentido:          'SALIDA',
    placa:            'WGY123',
    conductor_nombre: 'Luis Gómez',
    empresa:          null,
    kilometraje:      184523,
    observaciones:    'Sale a la iglesia San José',
    inconsistente:    0,
    inconsistencia_tipo: null,
    motivo_codigo:    'SERES_QUERIDOS',
    motivo_nombre:    'Seres queridos',
    // NULL por defecto porque el evento más común no tiene exequia: medido,
    // 334 de los 517 eventos de caso son recogida o traslado y van con
    // `exequia_id` en NULL. Los que SÍ la traen son los 183 de motivo EXEQUIAS.
    exequia_id:       null,
    destino:          null,
    ...extra,
  };
}

// Los tres eventos reales de la asistencia 599 (H360-2026-0556), tal como están
// en producción. Es el caso que destapó el filtro de sentido: los dos primeros
// son la recogida (nuestro carro sale y vuelve con el Ser Querido) y el tercero
// es el traslado al destino final, hecho por un proveedor y registrado como
// INGRESO — el que no se veía.
const EVENTOS_599 = [
  evento({
    registrado_at: '2026-12-08 20:38', sentido: 'SALIDA',
    placa: 'UDX027', conductor_nombre: 'ALEXIS ARIAS', empresa: null,
    motivo_codigo: 'SERES_QUERIDOS', motivo_nombre: 'Seres queridos', destino: null,
  }),
  evento({
    registrado_at: '2026-12-08 21:47', sentido: 'INGRESO',
    placa: 'UDX027', conductor_nombre: 'ALEXIS ARIAS', empresa: null,
    motivo_codigo: 'SERES_QUERIDOS', motivo_nombre: 'Seres queridos', destino: null,
  }),
  evento({
    registrado_at: '2026-12-09 05:50', sentido: 'INGRESO',
    placa: 'BWF778', conductor_nombre: 'Jhon castro', empresa: 'FUNERARIA PAEZ',
    motivo_codigo: 'TRASLADO_SERES_QUERIDOS', motivo_nombre: 'Traslado de seres queridos',
    destino: 'CEMENTERIO JARDINES DE LA ESPERANZA',
  }),
];

beforeEach(() => {
  db.query.mockReset();
  buscarUsuarioPorSam.mockReset();
  // El caché vive en el módulo: sin vaciarlo, una prueba hereda el nombre que
  // resolvió la anterior y la del caché pasaría sin probar nada.
  CACHE_NOMBRES_PORTERIA.clear();
});

describe('eventosPorteria', () => {
  test('asistencia que no existe: 404 y no se consulta portería', async () => {
    db.query.mockResolvedValueOnce([[]]);
    const res = resFalso();
    await eventosPorteria({ params: { id: '999' } }, res, e => { throw e });

    expect(res.codigo).toBe(404);
    expect(res.cuerpo).toEqual({ mensaje: 'Asistencia no encontrada' });
    expect(db.query).toHaveBeenCalledTimes(1);
    expect(buscarUsuarioPorSam).not.toHaveBeenCalled();
  });

  // Muchos casos no tienen ningún evento de portería: el módulo es nuevo y no
  // todo caso mueve vehículo. No es un error: se devuelve la lista vacía y el
  // F-90 no pinta el bloque.
  test('caso sin eventos: lista vacía, no error', async () => {
    db.query
      .mockResolvedValueOnce([[{ id: 351 }]])
      .mockResolvedValueOnce([[]]);
    const res = resFalso();
    const next = jest.fn();
    await eventosPorteria({ params: { id: '351' } }, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.codigo).toBe(200);
    expect(res.cuerpo).toEqual({ eventos: [] });
    // Sin eventos no hay a quién resolver: no se gasta un bind LDAP.
    expect(buscarUsuarioPorSam).not.toHaveBeenCalled();
  });

  test('un evento: devuelve todos los campos y el nombre resuelto', async () => {
    db.query
      .mockResolvedValueOnce([[{ id: 351 }]])
      .mockResolvedValueOnce([[evento()]]);
    buscarUsuarioPorSam.mockResolvedValue({ usuario: 'LBAUTISTA', nombre: 'Luis Bautista' });

    const res = resFalso();
    await eventosPorteria({ params: { id: '351' } }, res, e => { throw e });

    expect(res.codigo).toBe(200);
    expect(res.cuerpo).toEqual({
      eventos: [{
        registrado_at:     '2026-11-30 14:30',
        registrado_por:    'LBAUTISTA',
        registrado_nombre: 'Luis Bautista',
        sentido:           'SALIDA',
        placa:             'WGY123',
        conductor_nombre:  'Luis Gómez',
        empresa:           null,
        kilometraje:       184523,
        observaciones:     'Sale a la iglesia San José',
        inconsistente:     0,
        inconsistencia_tipo: null,
        motivo_codigo:     'SERES_QUERIDOS',
        motivo_nombre:     'Seres queridos',
        exequia_id:        null,
        destino:           null,
      }],
    });
  });

  // ── La regresión: ingresos Y salidas ────────────────────────────────────
  //
  // Medido contra producción (eventos con asistencia_id, sin anular):
  // SERES_QUERIDOS 82 ingresos / 79 salidas, SERES_QUERIDOS_TERCERIZADA 16 / 6,
  // TRASLADO_SERES_QUERIDOS 23 / 37. El filtro `sentido = 'SALIDA'` escondía
  // 121 eventos, entre ellos los 23 traslados registrados como ingreso.
  describe('todos los eventos, no solo las salidas', () => {
    test('NO hay filtro de sentido en el SQL', async () => {
      db.query
        .mockResolvedValueOnce([[{ id: 599 }]])
        .mockResolvedValueOnce([[]]);
      await eventosPorteria({ params: { id: '599' } }, resFalso(), e => { throw e });

      const [sql] = db.query.mock.calls[1];
      // Esta es LA aserción de la regresión: si vuelve un `e.sentido = '…'` al
      // WHERE, el F-90 vuelve a esconder los traslados que entran.
      expect(sql).not.toMatch(/e\.sentido\s*=/);
      expect(sql).not.toMatch(/sentido\s+(IN|!=|<>|LIKE)/i);
      expect(sql).not.toMatch(/'SALIDA'/);
      expect(sql).not.toMatch(/'INGRESO'/);
      // Pero el sentido SÍ se pide: es lo que la pantalla usa para etiquetar
      // cada renglón.
      expect(sql).toMatch(/e\.sentido,/);
      // Y los filtros que quedan son los que tienen que quedar.
      expect(sql).toMatch(/e\.anulado = 0/);
    });

    test('devuelve ingresos y salidas, con su sentido', async () => {
      db.query
        .mockResolvedValueOnce([[{ id: 599 }]])
        .mockResolvedValueOnce([EVENTOS_599]);
      buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Luis Bautista' });

      const res = resFalso();
      await eventosPorteria({ params: { id: '599' } }, res, e => { throw e });

      expect(res.cuerpo.eventos).toHaveLength(3);
      expect(res.cuerpo.eventos.map(e => e.sentido))
        .toEqual(['SALIDA', 'INGRESO', 'INGRESO']);
      // El tercero es el traslado del proveedor al destino final: el evento que
      // el filtro de sentido escondía.
      const traslado = res.cuerpo.eventos[2];
      expect(traslado.motivo_codigo).toBe('TRASLADO_SERES_QUERIDOS');
      expect(traslado.placa).toBe('BWF778');
      expect(traslado.empresa).toBe('FUNERARIA PAEZ');
      expect(traslado.destino).toBe('CEMENTERIO JARDINES DE LA ESPERANZA');
    });

    // El orden lo decide la base, no el controlador: en el caso 599 es lo que
    // deja los tres eventos en su secuencia real —sale la recogida, vuelve con
    // el Ser Querido, y al día siguiente el proveedor hace el traslado—.
    test('el orden es ascendente por registrado_at y no se recorta la lista', async () => {
      db.query
        .mockResolvedValueOnce([[{ id: 599 }]])
        .mockResolvedValueOnce([EVENTOS_599]);
      buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Luis Bautista' });

      const res = resFalso();
      await eventosPorteria({ params: { id: '599' } }, res, e => { throw e });

      expect(res.cuerpo.eventos.map(e => e.registrado_at))
        .toEqual(['2026-12-08 20:38', '2026-12-08 21:47', '2026-12-09 05:50']);

      const [sql] = db.query.mock.calls[1];
      expect(sql).toMatch(/ORDER BY e\.registrado_at ASC, e\.id ASC/);
      // Con LIMIT se perderían los movimientos posteriores: el traslado del 599
      // es el ÚLTIMO de los tres.
      expect(sql).not.toMatch(/LIMIT/);
    });
  });

  // ── El destino ──────────────────────────────────────────────────────────
  //
  // Medido: TRASLADO_SERES_QUERIDOS trae `$.destino` en los 60 eventos y los
  // otros dos motivos no lo traen en ninguno de sus 183. Ese es el
  // discriminador de qué fue el movimiento: el traslado lleva al Ser Querido a
  // un destino, los otros son la recogida inicial.
  describe('destino', () => {
    test('se lee de referencia_snapshot.$.destino', async () => {
      db.query
        .mockResolvedValueOnce([[{ id: 599 }]])
        .mockResolvedValueOnce([[]]);
      await eventosPorteria({ params: { id: '599' } }, resFalso(), e => { throw e });

      const [sql] = db.query.mock.calls[1];
      expect(sql).toMatch(
        /JSON_UNQUOTE\(JSON_EXTRACT\(e\.referencia_snapshot, '\$\.destino'\)\) AS destino/);
    });

    test('viaja cuando el traslado lo trae', async () => {
      db.query
        .mockResolvedValueOnce([[{ id: 599 }]])
        .mockResolvedValueOnce([[evento({
          sentido: 'INGRESO',
          motivo_codigo: 'TRASLADO_SERES_QUERIDOS',
          motivo_nombre: 'Traslado de seres queridos',
          destino: 'CEMENTERIO JARDINES DE LA ESPERANZA',
        })]]);
      buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Luis Bautista' });

      const res = resFalso();
      await eventosPorteria({ params: { id: '599' } }, res, e => { throw e });

      expect(res.cuerpo.eventos[0].destino).toBe('CEMENTERIO JARDINES DE LA ESPERANZA');
    });

    // En la recogida la clave no existe en el snapshot y JSON_EXTRACT devuelve
    // NULL: el campo viaja nulo para que la pantalla no pinte un renglón de
    // destino vacío.
    test('queda nulo cuando el evento no lo trae', async () => {
      db.query
        .mockResolvedValueOnce([[{ id: 599 }]])
        .mockResolvedValueOnce([[evento({ destino: null })]]);
      buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Luis Bautista' });

      const res = resFalso();
      await eventosPorteria({ params: { id: '599' } }, res, e => { throw e });

      expect(res.cuerpo.eventos[0]).toHaveProperty('destino', null);
    });

    // JSON_UNQUOTE de un null de JSON devuelve la CADENA 'null', no NULL. Hoy
    // no pasa —la clave viene o falta—, pero si portería empezara a guardar
    // `"destino": null` la pantalla mostraría «Destino: null» a quien sigue el
    // caso.
    test("un 'null' de JSON no se muestra como destino", async () => {
      db.query
        .mockResolvedValueOnce([[{ id: 599 }]])
        .mockResolvedValueOnce([[evento({ destino: 'null' }), evento({ destino: '' })]]);
      buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Luis Bautista' });

      const res = resFalso();
      await eventosPorteria({ params: { id: '599' } }, res, e => { throw e });

      expect(res.cuerpo.eventos.map(e => e.destino)).toEqual([null, null]);
    });
  });

  // Un evento anulado no ocurrió, y mostrarlo sería contarle a la familia un
  // movimiento que portería ya corrigió.
  test('las anuladas se excluyen en la consulta', async () => {
    db.query
      .mockResolvedValueOnce([[{ id: 351 }]])
      .mockResolvedValueOnce([[]]);
    const res = resFalso();
    await eventosPorteria({ params: { id: '351' } }, res, e => { throw e });

    const [sql, params] = db.query.mock.calls[1];
    expect(sql).toMatch(/e\.anulado = 0/);
    // Tres placeholders, el mismo id: `asistencia_id`, la lista del JSON de un
    // registro compartido, y la exequia del caso.
    expect(params).toEqual(['351', '351', '351']);
    // Con su único evento anulado, el caso queda sin nada que mostrar.
    expect(res.cuerpo).toEqual({ eventos: [] });
  });

  // Los tres motivos que aparecen son de Ser Querido, así que no se filtra por
  // motivo: filtrar escondería los traslados y las tercerizadas. El motivo
  // viaja porque es lo que distingue una recogida de un traslado al destino.
  test('no se filtra por motivo y el motivo viaja tal como lo da la base', async () => {
    db.query
      .mockResolvedValueOnce([[{ id: 352 }]])
      .mockResolvedValueOnce([[
        evento({ motivo_codigo: 'TRASLADO_SERES_QUERIDOS', motivo_nombre: 'Traslado de seres queridos' }),
        evento({ motivo_codigo: 'SERES_QUERIDOS_TERCERIZADA', motivo_nombre: 'Seres queridos tercerizada' }),
      ]]);
    buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Luis Bautista' });

    const res = resFalso();
    await eventosPorteria({ params: { id: '352' } }, res, e => { throw e });

    expect(res.cuerpo.eventos.map(e => e.motivo_codigo))
      .toEqual(['TRASLADO_SERES_QUERIDOS', 'SERES_QUERIDOS_TERCERIZADA']);
    expect(res.cuerpo.eventos.map(e => e.motivo_nombre))
      .toEqual(['Traslado de seres queridos', 'Seres queridos tercerizada']);
    const [sql] = db.query.mock.calls[1];
    expect(sql).not.toMatch(/m\.codigo\s*=/);
    expect(sql).not.toMatch(/motivo_id\s*=\s*\?/);
  });

  // El agrupado por exequia lo hace la PANTALLA, con el `exequia_id` que esta
  // consulta devuelve. Acá sale una lista plana y en orden: agrupar en SQL
  // obligaría a devolver dos listas o un objeto con llaves, y el bloque
  // cronológico tendría que rearmar el orden igual.
  //
  // (Esta prueba antes afirmaba lo contrario —«no se agrupa ni se filtra por
  // exequia», con un `expect(sql).not.toMatch(/exequia_id/)`— sobre la premisa
  // de que `exequia_id` nunca se llenaba. Era falsa: se llena, y en 181 eventos
  // es la ÚNICA atadura al caso.)
  test('no se agrupa en SQL: lista plana con el exequia_id adentro', async () => {
    db.query
      .mockResolvedValueOnce([[{ id: 351 }]])
      .mockResolvedValueOnce([[evento()]]);
    buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Luis Bautista' });
    const res = resFalso();
    await eventosPorteria({ params: { id: '351' } }, res, e => { throw e });

    const [sql] = db.query.mock.calls[1];
    expect(sql).toMatch(/e\.exequia_id,/);
    expect(sql).not.toMatch(/GROUP BY/);
    expect(Array.isArray(res.cuerpo.eventos)).toBe(true);
  });

  // No se usa la vista v_por_movimientos del módulo de portería (que ya filtra
  // los anulados) porque no expone asistencia_id: se leerían los eventos de
  // otro caso o ninguno.
  test('se lee por_eventos, no la vista del módulo', async () => {
    db.query
      .mockResolvedValueOnce([[{ id: 351 }]])
      .mockResolvedValueOnce([[evento()]]);
    buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Luis Bautista' });
    await eventosPorteria({ params: { id: '351' } }, resFalso(), e => { throw e });

    const [sql] = db.query.mock.calls[1];
    expect(sql).toMatch(/FROM por_eventos e/);
    expect(sql).toMatch(/JOIN por_motivos m ON m\.id = e\.motivo_id/);
    expect(sql).not.toMatch(/v_por_movimientos/);
  });

  // registrado_at es un DATETIME y el pool no usa dateStrings: devuelto como
  // objeto, Express lo serializa en UTC y un evento de las 14:30 llegaría como
  // 19:30Z — la pantalla mostraría la hora corrida, o el día anterior si fue de
  // madrugada (el traslado del 599 es a las 05:50). Por eso se formatea en SQL.
  test('la fecha y hora se formatean en SQL, no se mandan como Date', async () => {
    db.query
      .mockResolvedValueOnce([[{ id: 351 }]])
      .mockResolvedValueOnce([[evento()]]);
    buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Luis Bautista' });
    const res = resFalso();
    await eventosPorteria({ params: { id: '351' } }, res, e => { throw e });

    const [sql] = db.query.mock.calls[1];
    expect(sql).toMatch(/DATE_FORMAT\(e\.registrado_at, '%Y-%m-%d %H:%i'\) AS registrado_at/);
    // Y lo que sale es la cadena de la base, no un Date ni un ISO con zona.
    expect(res.cuerpo.eventos[0].registrado_at).toBe('2026-11-30 14:30');
    expect(typeof res.cuerpo.eventos[0].registrado_at).toBe('string');
  });

  // Hay eventos marcados inconsistentes: portería detectó algo raro (salió un
  // vehículo que ya estaba afuera, entró uno que ya estaba dentro). La marca
  // viaja para que la pantalla la resalte; esconderla no ayuda a nadie.
  test('la marca de inconsistente y su tipo viajan a la pantalla', async () => {
    db.query
      .mockResolvedValueOnce([[{ id: 351 }]])
      .mockResolvedValueOnce([[
        evento({ inconsistente: 1, inconsistencia_tipo: 'SALIDA_ESTANDO_FUERA' }),
        evento({ sentido: 'INGRESO', inconsistente: 1, inconsistencia_tipo: 'INGRESO_ESTANDO_DENTRO' }),
      ]]);
    buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Luis Bautista' });

    const res = resFalso();
    await eventosPorteria({ params: { id: '351' } }, res, e => { throw e });

    expect(res.cuerpo.eventos.map(e => e.inconsistente)).toEqual([1, 1]);
    expect(res.cuerpo.eventos.map(e => e.inconsistencia_tipo))
      .toEqual(['SALIDA_ESTANDO_FUERA', 'INGRESO_ESTANDO_DENTRO']);
  });

  // referencia_texto es una columna que el módulo no llena. Si se pidiera, la
  // pantalla tendría un renglón que siempre dice «—».
  test('no se pide referencia_texto, que nunca se llena', async () => {
    db.query
      .mockResolvedValueOnce([[{ id: 351 }]])
      .mockResolvedValueOnce([[evento()]]);
    buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Luis Bautista' });
    const res = resFalso();
    await eventosPorteria({ params: { id: '351' } }, res, e => { throw e });

    expect(db.query.mock.calls[1][0]).not.toMatch(/referencia_texto/);
    expect(res.cuerpo.eventos[0]).not.toHaveProperty('referencia_texto');
  });

  // Mejor mostrar «JSERRANO» que un hueco: el usuario de AD es lo que ya se ve
  // en el módulo de portería y alcanza para saber a quién preguntarle.
  test('LDAP que no encuentra al usuario: cae al usuario de AD', async () => {
    db.query
      .mockResolvedValueOnce([[{ id: 351 }]])
      .mockResolvedValueOnce([[evento({ registrado_por: 'JSERRANO' })]]);
    buscarUsuarioPorSam.mockResolvedValue(null);

    const res = resFalso();
    await eventosPorteria({ params: { id: '351' } }, res, e => { throw e });

    expect(res.codigo).toBe(200);
    expect(res.cuerpo.eventos[0].registrado_nombre).toBe('JSERRANO');
    expect(res.cuerpo.eventos[0].registrado_por).toBe('JSERRANO');
  });

  // El directorio caído no puede tumbar el F-90: es la razón de que este dato
  // viaje en su propio endpoint y no dentro del detalle de la asistencia.
  test('LDAP que falla: responde igual, con el usuario de AD', async () => {
    db.query
      .mockResolvedValueOnce([[{ id: 351 }]])
      .mockResolvedValueOnce([[evento({ registrado_por: 'LMENDOZA' })]]);
    buscarUsuarioPorSam.mockRejectedValue(new Error('ETIMEDOUT'));

    const res = resFalso();
    const next = jest.fn();
    await eventosPorteria({ params: { id: '351' } }, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.codigo).toBe(200);
    expect(res.cuerpo.eventos[0].registrado_nombre).toBe('LMENDOZA');
  });

  // Son un puñado de porteros y su nombre no cambia: cada consulta hace un bind
  // LDAP completo. La recogida sale y vuelve en el mismo turno, así que los dos
  // eventos del par los registra casi siempre el mismo portero y repetir el
  // bind por cada fila es costo puro. Ahora se piden MÁS filas que antes, así
  // que el caché importa más.
  test('el caché no repite la consulta LDAP para el mismo portero', async () => {
    db.query
      .mockResolvedValueOnce([[{ id: 599 }]])
      .mockResolvedValueOnce([[
        evento({ registrado_at: '2026-12-08 20:38', sentido: 'SALIDA',  registrado_por: 'BORTEGA' }),
        evento({ registrado_at: '2026-12-08 21:47', sentido: 'INGRESO', registrado_por: 'BORTEGA' }),
      ]])
      .mockResolvedValueOnce([[{ id: 420 }]])
      .mockResolvedValueOnce([[evento({ registrado_por: 'BORTEGA' })]]);
    buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Brandon Ortega' });

    const primera = resFalso();
    await eventosPorteria({ params: { id: '599' } }, primera, e => { throw e });
    const segunda = resFalso();
    await eventosPorteria({ params: { id: '420' } }, segunda, e => { throw e });

    expect(primera.cuerpo.eventos.map(e => e.registrado_nombre))
      .toEqual(['Brandon Ortega', 'Brandon Ortega']);
    expect(segunda.cuerpo.eventos[0].registrado_nombre).toBe('Brandon Ortega');
    // Dos filas en una petición y otra en la siguiente: un solo bind en total.
    expect(buscarUsuarioPorSam).toHaveBeenCalledTimes(1);
  });

  // Dos porteros distintos sí son dos binds: el caché ahorra repeticiones, no
  // debe devolver el nombre de otro. En el 599 pasa de verdad: la recogida es
  // de la noche y el traslado de las 05:50, otro turno.
  test('dos porteros distintos: cada uno con su nombre', async () => {
    db.query
      .mockResolvedValueOnce([[{ id: 599 }]])
      .mockResolvedValueOnce([[
        evento({ registrado_at: '2026-12-08 20:38', registrado_por: 'LBAUTISTA' }),
        evento({ registrado_at: '2026-12-09 05:50', sentido: 'INGRESO', registrado_por: 'LMENDOZA' }),
      ]]);
    buscarUsuarioPorSam.mockImplementation(async sam =>
      ({ LBAUTISTA: { nombre: 'Luis Bautista' }, LMENDOZA: { nombre: 'Lina Mendoza' } }[sam] || null));

    const res = resFalso();
    await eventosPorteria({ params: { id: '599' } }, res, e => { throw e });

    expect(res.cuerpo.eventos.map(e => e.registrado_nombre))
      .toEqual(['Luis Bautista', 'Lina Mendoza']);
    expect(buscarUsuarioPorSam).toHaveBeenCalledTimes(2);
  });

  // La asistencia se consulta por el id de la URL y los eventos por el mismo
  // id: nadie se trae los eventos de un caso ajeno pasando otro parámetro.
  test('los eventos se buscan por el id de la asistencia de la URL', async () => {
    db.query
      .mockResolvedValueOnce([[{ id: 351 }]])
      .mockResolvedValueOnce([[evento()]]);
    buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Luis Bautista' });

    await eventosPorteria(
      { params: { id: '351' }, query: { asistencia_id: '999' }, body: { asistencia_id: '999' } },
      resFalso(), e => { throw e });

    expect(db.query.mock.calls[0][1]).toEqual(['351']);
    expect(db.query.mock.calls[1][1]).toEqual(['351', '351', '351']);
    // Y el id va como parámetro, no interpolado en el SQL.
    expect(db.query.mock.calls[1][0]).toMatch(/e\.asistencia_id = \?/);
    expect(db.query.mock.calls[1][0]).not.toMatch(/351/);
  });

  test('un fallo de la base va al manejador de errores, no se traga', async () => {
    db.query.mockRejectedValueOnce(new Error('ER_NO_SUCH_TABLE'));
    const next = jest.fn();
    await eventosPorteria({ params: { id: '351' } }, resFalso(), next);

    expect(next).toHaveBeenCalledWith(expect.objectContaining({ message: 'ER_NO_SUCH_TABLE' }));
  });

  // El endpoint hermano /ingreso-porteria ya está desplegado y el renglón del
  // F-01 lo usa: el renombre y el haber quitado el filtro de sentido acá no
  // pueden haberle cambiado el contrato de paso. Él SÍ filtra
  // `sentido = 'INGRESO'`, SÍ lleva LIMIT 1 y sigue devolviendo
  // { ingreso, ingresos }.
  test('no se le toca el contrato al endpoint hermano del F-01', async () => {
    const { ingresoPorteria } = require('../asistencias.controller');
    db.query
      .mockResolvedValueOnce([[{ id: 351 }]])
      .mockResolvedValueOnce([[{
        registrado_at: '2026-11-30 14:30', registrado_por: 'LBAUTISTA',
        inconsistente: 0, inconsistencia_tipo: null,
        motivo_codigo: 'SERES_QUERIDOS', motivo_nombre: 'Seres queridos', ingresos: 1,
      }]]);
    buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Luis Bautista' });

    const res = resFalso();
    await ingresoPorteria({ params: { id: '351' } }, res, e => { throw e });

    expect(Object.keys(res.cuerpo).sort()).toEqual(['ingreso', 'ingresos']);
    expect(res.cuerpo.ingreso.registrado_at).toBe('2026-11-30 14:30');
    expect(Object.keys(res.cuerpo.ingreso).sort()).toEqual([
      'compartido', 'inconsistencia_tipo', 'inconsistente', 'motivo_codigo',
      'motivo_nombre', 'registrado_at', 'registrado_nombre', 'registrado_por',
    ]);
    expect(db.query.mock.calls[1][0]).toMatch(/e\.sentido = 'INGRESO'/);
    expect(db.query.mock.calls[1][0]).toMatch(/LIMIT 1/);
  });

  // ── Vehículo compartido ──────────────────────────────────────────────────
  //
  // Portería puede llevar a varios Seres Queridos en UN evento (hasta 10 según
  // su openapi.yaml): `asistencia_id` guarda al primero y los demás van a
  // `referencia_snapshot.$.asistencias[].id` (migración 010 de Portería). Si
  // esta consulta mirara solo `asistencia_id`, el F-90 del segundo Ser Querido
  // saldría sin el bloque de portería: el vehículo que lo movió existe y está
  // registrado, pero su caso no lo veía.
  describe('registro compartido: varios Seres Queridos en un evento', () => {
    test('el WHERE mira asistencia_id Y la lista del JSON, con el id parametrizado', async () => {
      db.query
        .mockResolvedValueOnce([[{ id: 351 }]])
        .mockResolvedValueOnce([[]]);
      await eventosPorteria({ params: { id: '351' } }, resFalso(), e => { throw e });

      const [sql, params] = db.query.mock.calls[1];
      expect(sql).toMatch(/e\.asistencia_id = \?/);
      // JSON_TABLE y no JSON_CONTAINS: con snapshot NULL o sin la clave
      // `asistencias`, JSON_CONTAINS devuelve NULL en vez de 0, y obliga a
      // CAST(? AS JSON), que con un id no numérico revienta la consulta.
      expect(sql).toMatch(/JSON_TABLE\(e\.referencia_snapshot, '\$\.asistencias\[\*\]'/);
      expect(sql).toMatch(/COLUMNS \(asistencia_id BIGINT PATH '\$\.id'\)/);
      expect(sql).not.toMatch(/JSON_CONTAINS/);
      expect(sql).not.toMatch(/351/);
      expect(params).toEqual(['351', '351', '351']);
      // Y al quitar el filtro de sentido no se perdió el que sí tiene que
      // estar: el de los anulados.
      expect(sql).toMatch(/e\.anulado = 0/);
    });

    // El Ser Querido que está en `asistencia_id` sigue viéndose igual.
    test('reconoce al que está en asistencia_id', async () => {
      db.query
        .mockResolvedValueOnce([[{ id: 351 }]])
        .mockResolvedValueOnce([[evento()]]);
      buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Luis Bautista' });

      const res = resFalso();
      await eventosPorteria({ params: { id: '351' } }, res, e => { throw e });

      expect(res.cuerpo.eventos).toHaveLength(1);
      expect(res.cuerpo.eventos[0].placa).toBe('WGY123');
    });

    // El segundo del vehículo: la base lo devuelve porque su id está en el
    // JSON, y el F-90 lista sus movimientos como los de cualquier otro caso.
    // Van la salida y el ingreso del mismo vehículo, en el orden en que
    // ocurrieron.
    test('reconoce al que está solo en la lista del JSON', async () => {
      db.query
        .mockResolvedValueOnce([[{ id: 352 }]])
        .mockResolvedValueOnce([[
          evento({ registrado_at: '2026-12-08 20:38', sentido: 'SALIDA',  placa: 'UDX027' }),
          evento({ registrado_at: '2026-12-08 21:47', sentido: 'INGRESO', placa: 'UDX027' }),
        ]]);
      buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Luis Bautista' });

      const res = resFalso();
      await eventosPorteria({ params: { id: '352' } }, res, e => { throw e });

      expect(res.codigo).toBe(200);
      expect(res.cuerpo.eventos.map(e => e.registrado_at))
        .toEqual(['2026-12-08 20:38', '2026-12-08 21:47']);
      expect(res.cuerpo.eventos.map(e => e.sentido)).toEqual(['SALIDA', 'INGRESO']);
      // La forma de la respuesta es la nueva: una sola clave, `eventos`.
      expect(Object.keys(res.cuerpo)).toEqual(['eventos']);
    });

    // Un caso que no está ni en `asistencia_id` ni en el JSON de ningún evento
    // sigue sin eventos: quitar el filtro de sentido no puede volver la
    // consulta un colador que le regale los movimientos de otro caso.
    test('no reconoce a quien no está en ninguno de los dos', async () => {
      db.query
        .mockResolvedValueOnce([[{ id: 777 }]])
        .mockResolvedValueOnce([[]]);
      const res = resFalso();
      await eventosPorteria({ params: { id: '777' } }, res, e => { throw e });

      expect(res.codigo).toBe(200);
      expect(res.cuerpo).toEqual({ eventos: [] });
      expect(buscarUsuarioPorSam).not.toHaveBeenCalled();
    });

    // `referencia_snapshot` es nullable y está en NULL en la mayoría de los
    // eventos: la consulta no se puede romper ni descartar esas filas. Es la
    // misma columna de la que sale `destino`, así que pedirlo tampoco puede
    // volverse un filtro encubierto.
    test('referencia_snapshot NULL no rompe ni esconde los eventos', async () => {
      db.query
        .mockResolvedValueOnce([[{ id: 351 }]])
        .mockResolvedValueOnce([[evento()]]);
      buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Luis Bautista' });

      const res = resFalso();
      const next = jest.fn();
      await eventosPorteria({ params: { id: '351' } }, res, next);

      expect(next).not.toHaveBeenCalled();
      expect(res.cuerpo.eventos).toHaveLength(1);
      expect(res.cuerpo.eventos[0].destino).toBeNull();
      // JSON_TABLE sobre un snapshot NULL no produce filas: el EXISTS vale 0 y
      // el OR deja pasar la fila por `asistencia_id`, sin NULL de por medio. Y
      // el destino sale con JSON_EXTRACT en el SELECT, no en el WHERE: un
      // snapshot NULL da un destino NULL, no una fila menos.
      const [sql] = db.query.mock.calls[1];
      expect(sql).toMatch(/OR EXISTS\(SELECT 1/);
      expect(sql).not.toMatch(/WHERE[\s\S]*destino/);
    });
  });

  // ── Eventos atados por exequia ──────────────────────────────────────────
  //
  // La tercera forma en que portería ata un evento a un caso, y la que faltaba.
  // Cuando el motivo es EXEQUIAS, su resolutor llena `exequia_id` y deja
  // `asistencia_id` en NULL (textual en src/porteria/services/detalleEvento.js,
  // caso 'EXEQUIA'); quien sabe de quién es el caso es `exequias.asistencia_id`.
  //
  // Medido contra producción al escribir esto:
  //
  //   motivo                      solo asist.  solo exequia  ambos  total
  //   EXEQUIAS                              0           181      2    183
  //   SERES_QUERIDOS                      196             0      0    196
  //   TRASLADO_SERES_QUERIDOS             108             0      0    108
  //   SERES_QUERIDOS_TERCERIZADA           45             0      0     45
  //
  // 181 eventos de exequias —124 salidas y 57 ingresos sobre 114 exequias— no
  // se veían NUNCA desde el F-90: justo los movimientos del vehículo del
  // sepelio, lo más pertinente de la pestaña.
  describe('eventos atados por exequia', () => {
    test('el WHERE mira también la exequia del caso, con el id parametrizado', async () => {
      db.query
        .mockResolvedValueOnce([[{ id: 639 }]])
        .mockResolvedValueOnce([[]]);
      await eventosPorteria({ params: { id: '639' } }, resFalso(), e => { throw e });

      const [sql, params] = db.query.mock.calls[1];
      // La rama nueva: la exequia del evento tiene que ser una exequia de ESTA
      // asistencia. No `e.exequia_id = ?`, que compararía el id de la exequia
      // con el de la asistencia y traería los eventos de un caso ajeno.
      expect(sql).toMatch(/FROM exequias x/);
      expect(sql).toMatch(/x\.id = e\.exequia_id/);
      expect(sql).toMatch(/x\.asistencia_id = \?/);
      // Las tres ataduras conviven: la nueva no reemplazó a ninguna.
      expect(sql).toMatch(/e\.asistencia_id = \?/);
      expect(sql).toMatch(/JSON_TABLE\(e\.referencia_snapshot, '\$\.asistencias\[\*\]'/);
      expect(params).toEqual(['639', '639', '639']);
      expect(sql).not.toMatch(/639/);
      // Y los filtros que tienen que seguir estando siguen estando.
      expect(sql).toMatch(/e\.anulado = 0/);
      expect(sql).not.toMatch(/e\.sentido\s*=/);
    });

    // El caso de la tarea: la exequia 587 es de la asistencia 639 y sus dos
    // eventos (1152 SALIDA y 1153 INGRESO) traen `exequia_id = 587` con
    // `asistencia_id` en NULL. Antes el F-90 de la 639 no los mostraba.
    test('encuentra el evento atado SOLO por exequia_id', async () => {
      db.query
        .mockResolvedValueOnce([[{ id: 639 }]])
        .mockResolvedValueOnce([[
          // Sin `asistencia_id` en la fila a propósito: el SELECT no lo pide,
          // porque la respuesta no lo usa. Lo que la fila representa es un
          // evento cuyo `asistencia_id` está en NULL en la base y que llegó
          // igual, por la rama de exequia del WHERE.
          evento({
            registrado_at: '2026-12-15 15:04', sentido: 'SALIDA', placa: 'LVZ087',
            exequia_id: 587, motivo_codigo: 'EXEQUIAS', motivo_nombre: 'Exequias',
          }),
          evento({
            registrado_at: '2026-12-15 15:17', sentido: 'INGRESO', placa: 'LVZ087',
            exequia_id: 587, motivo_codigo: 'EXEQUIAS', motivo_nombre: 'Exequias',
          }),
        ]]);
      buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Luis Bautista' });

      const res = resFalso();
      await eventosPorteria({ params: { id: '639' } }, res, e => { throw e });

      expect(res.codigo).toBe(200);
      expect(res.cuerpo.eventos).toHaveLength(2);
      expect(res.cuerpo.eventos.map(e => e.exequia_id)).toEqual([587, 587]);
      expect(res.cuerpo.eventos.map(e => e.sentido)).toEqual(['SALIDA', 'INGRESO']);
      expect(res.cuerpo.eventos.map(e => e.registrado_at))
        .toEqual(['2026-12-15 15:04', '2026-12-15 15:17']);
    });

    // El `exequia_id` es lo que le permite a la pantalla colgar el movimiento de
    // la tarjeta de SU exequia. Sin él, un caso con dos exequias tiene dos
    // salidas del carro fúnebre y nada que diga cuál fue a cuál.
    test('devuelve exequia_id y lo manda como número, no como cadena', async () => {
      db.query
        .mockResolvedValueOnce([[{ id: 639 }]])
        .mockResolvedValueOnce([[evento({ exequia_id: '587' })]]);
      buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Luis Bautista' });

      const res = resFalso();
      await eventosPorteria({ params: { id: '639' } }, res, e => { throw e });

      // La pantalla lo compara con el id de la tarjeta de exequia: si viajara
      // como '587' el `===` fallaría y el movimiento caería al bloque
      // cronológico, que es el bug anterior con otra cara.
      expect(res.cuerpo.eventos[0].exequia_id).toBe(587);
      expect(typeof res.cuerpo.eventos[0].exequia_id).toBe('number');
      expect(db.query.mock.calls[1][0]).toMatch(/e\.exequia_id,/);
    });

    // Los 334 eventos de recogida y traslado no tienen exequia: su `exequia_id`
    // viaja NULL y la pantalla los deja en el bloque cronológico.
    test('el atado solo por asistencia_id sigue entrando, con exequia_id nulo', async () => {
      db.query
        .mockResolvedValueOnce([[{ id: 351 }]])
        .mockResolvedValueOnce([[evento({ motivo_codigo: 'SERES_QUERIDOS' })]]);
      buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Luis Bautista' });

      const res = resFalso();
      await eventosPorteria({ params: { id: '351' } }, res, e => { throw e });

      expect(res.cuerpo.eventos).toHaveLength(1);
      expect(res.cuerpo.eventos[0]).toHaveProperty('exequia_id', null);
      expect(res.cuerpo.eventos[0].motivo_codigo).toBe('SERES_QUERIDOS');
    });

    // El caso raro, 2 de los 183: el evento 916 de la asistencia 612 trae
    // `asistencia_id = 612` Y `exequia_id = 558`, y la 558 es exequia de la 612.
    // Las dos ramas del OR dan verdadero y el evento NO se puede duplicar: son
    // predicados del WHERE (dos EXISTS, semi-joins), no JOINs. Verificado
    // también contra producción: la 612 devuelve el 916 una sola vez.
    test('el que trae los DOS campos aparece una sola vez', async () => {
      db.query
        .mockResolvedValueOnce([[{ id: 612 }]])
        .mockResolvedValueOnce([[
          evento({
            registrado_at: '2026-12-10 20:37', sentido: 'INGRESO',
            exequia_id: null, motivo_codigo: 'SERES_QUERIDOS', motivo_nombre: 'Seres queridos',
          }),
          evento({
            registrado_at: '2026-12-12 08:59', sentido: 'SALIDA',
            exequia_id: 558, motivo_codigo: 'EXEQUIAS', motivo_nombre: 'Exequias',
          }),
        ]]);
      buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Luis Bautista' });

      const res = resFalso();
      await eventosPorteria({ params: { id: '612' } }, res, e => { throw e });

      expect(res.cuerpo.eventos).toHaveLength(2);
      expect(res.cuerpo.eventos.map(e => e.exequia_id)).toEqual([null, 558]);
      // Y no se usó un JOIN contra exequias en el FROM, que es lo que SÍ
      // duplicaría la fila si una asistencia tuviera dos exequias.
      const [sql] = db.query.mock.calls[1];
      expect(sql).not.toMatch(/JOIN exequias/);
      expect(sql).toMatch(/OR EXISTS\(SELECT 1\s*\n?\s*FROM exequias x/);
    });

    // Lo que la ampliación NO puede volverse: un colador. El vínculo se exige
    // contra `exequias.asistencia_id`, así que la exequia de OTRO caso no trae
    // sus movimientos al F-90 de este. La base no devuelve esas filas; lo que
    // esta prueba fija es que la condición esté escrita así en el SQL.
    test('la exequia de OTRA asistencia no entra', async () => {
      db.query
        .mockResolvedValueOnce([[{ id: 777 }]])
        .mockResolvedValueOnce([[]]);
      const res = resFalso();
      await eventosPorteria({ params: { id: '777' } }, res, e => { throw e });

      const [sql, params] = db.query.mock.calls[1];
      // El id de la URL se compara con la ASISTENCIA de la exequia, nunca con
      // el id de la exequia: `e.exequia_id = ?` suelto sería justo el colador
      // —la exequia 777 de cualquier otro caso—.
      expect(sql).toMatch(/x\.id = e\.exequia_id\s*\n?\s*AND x\.asistencia_id = \?/);
      expect(sql).not.toMatch(/e\.exequia_id = \?/);
      expect(params).toEqual(['777', '777', '777']);
      expect(res.cuerpo).toEqual({ eventos: [] });
      expect(buscarUsuarioPorSam).not.toHaveBeenCalled();
    });

    // Una exequia cancelada igual tuvo movimientos, y esconderlos sería borrar
    // de la vista un vehículo que de verdad salió. Hoy no cambia nada (las 114
    // exequias con eventos están PROGRAMADA y ninguna de las 20 CANCELADA tiene
    // evento), pero el día que se cancele una ya usada el F-90 tiene que seguir
    // mostrando lo que ocurrió.
    test('no se filtra por el estado de la exequia', async () => {
      db.query
        .mockResolvedValueOnce([[{ id: 639 }]])
        .mockResolvedValueOnce([[]]);
      await eventosPorteria({ params: { id: '639' } }, resFalso(), e => { throw e });

      const [sql] = db.query.mock.calls[1];
      expect(sql).not.toMatch(/x\.estado/);
      expect(sql).not.toMatch(/CANCELADA/);
    });

    // Un evento de exequia anulado tampoco ocurrió: el filtro de anulados es
    // del evento, no de la rama, y vale igual para la atadura nueva.
    test('un evento de exequia anulado se excluye igual', async () => {
      db.query
        .mockResolvedValueOnce([[{ id: 639 }]])
        .mockResolvedValueOnce([[]]);
      const res = resFalso();
      await eventosPorteria({ params: { id: '639' } }, res, e => { throw e });

      const [sql] = db.query.mock.calls[1];
      // El AND del anulado va FUERA del paréntesis de las tres ataduras: si
      // quedara dentro del OR, una rama verdadera traería el evento anulado.
      expect(sql).toMatch(/\)\s*\n?\s*AND e\.anulado = 0/);
      expect(res.cuerpo).toEqual({ eventos: [] });
    });
  });

  // ── Lo más delicado: el portón y el F-01 NO se amplían ───────────────────
  //
  // `ingresoPorteria` (el renglón «Ingreso Ser Querido» del F-01) y
  // `tieneIngresoPorteria` (el portón para avanzar a PRESERVACION) comparten
  // con el F-90 el fragmento EVENTO_ES_DE_LA_ASISTENCIA, pero NO la ampliación
  // por exequia: para ellos sería falsa. Un INGRESO atado a una exequia es el
  // carro fúnebre volviendo del cementerio, no el Ser Querido llegando al
  // laboratorio.
  //
  // Medido al escribir esto: 55 ingresos atados solo a una exequia en 52
  // asistencias, y en 8 de esas 52 NO hay ningún ingreso propio. Ampliar el
  // portón abriría esas 8 con el regreso del sepelio y el caso pasaría a
  // PRESERVACION sin que quede nunca a qué hora llegó el Ser Querido. En las
  // otras 44 la hora del F-01 no cambiaría —el ingreso real siempre es más
  // antiguo, verificado: cero casos al revés, y el ORDER BY ASC LIMIT 1 lo
  // elige—, pero el conteo `ingresos` sí, y las 44 mostrarían la advertencia de
  // «más de un ingreso» por un evento que no es un ingreso del Ser Querido.
  describe('el portón y el F-01 conservan su match, sin exequia', () => {
    const { ingresoPorteria, tieneIngresoPorteria } = require('../asistencias.controller');

    test('tieneIngresoPorteria no mira exequias y sigue con dos parámetros', async () => {
      db.query.mockResolvedValueOnce([[{ hay: 0 }]]);
      await tieneIngresoPorteria('639');

      const [sql, params] = db.query.mock.calls[0];
      // La rama de exequia NO está: ni la tabla, ni el tercer parámetro.
      expect(sql).not.toMatch(/exequias/);
      expect(sql).not.toMatch(/exequia_id/);
      expect(params).toEqual(['639', '639']);
      // Y lo suyo sigue entero: el fragmento compartido y sus dos filtros.
      expect(sql).toMatch(/e\.asistencia_id = \?/);
      expect(sql).toMatch(/JSON_TABLE\(e\.referencia_snapshot, '\$\.asistencias\[\*\]'/);
      expect(sql).toMatch(/e\.sentido = 'INGRESO'/);
      expect(sql).toMatch(/e\.anulado = 0/);
    });

    // La consecuencia operativa, con uno de los 8 casos reales: la asistencia
    // 504 tiene el INGRESO 25 atado a su exequia 468 y NINGÚN ingreso propio.
    // Con el match ampliado el portón se abriría con el regreso del sepelio; sin
    // ampliar se queda cerrado, que es lo correcto —el Ser Querido no tiene hora
    // de llegada registrada y el caso no debe pasar a PRESERVACION sin ella—.
    // Las otras 7 son 509, 513, 525, 531, 532, 540 y 543.
    test('un evento atado solo a una exequia NO abre el portón', async () => {
      // La base no devuelve esa fila porque el WHERE no la pide: el EXISTS da 0
      // aunque el caso tenga el INGRESO de su exequia sin anular.
      db.query.mockResolvedValueOnce([[{ hay: 0 }]]);
      expect(await tieneIngresoPorteria('504')).toBe(false);
      expect(db.query.mock.calls[0][0]).not.toMatch(/exequias/);
      expect(db.query.mock.calls[0][1]).toEqual(['504', '504']);
    });

    test('ingresoPorteria no mira exequias y sigue con dos parámetros', async () => {
      db.query
        .mockResolvedValueOnce([[{ id: 639 }]])
        .mockResolvedValueOnce([[]]);
      const res = resFalso();
      await ingresoPorteria({ params: { id: '639' } }, res, e => { throw e });

      const [sql, params] = db.query.mock.calls[1];
      expect(sql).not.toMatch(/exequias/);
      expect(sql).not.toMatch(/exequia_id/);
      expect(params).toEqual(['639', '639']);
      expect(sql).toMatch(/e\.sentido = 'INGRESO'/);
      expect(sql).toMatch(/LIMIT 1/);
    });

    // El renglón del F-01 de la 504: sin ingreso propio no se pinta, y el
    // INGRESO 25 de su exequia 468 no se cuela como hora de llegada del Ser
    // Querido. Mostrarlo sería decirle a la familia que llegó al laboratorio a
    // la hora en que el carro fúnebre volvió del cementerio.
    test('el F-01 no muestra como ingreso del Ser Querido un evento de exequia', async () => {
      db.query
        .mockResolvedValueOnce([[{ id: 504 }]])
        .mockResolvedValueOnce([[]]);
      const res = resFalso();
      await ingresoPorteria({ params: { id: '504' } }, res, e => { throw e });

      expect(res.cuerpo).toEqual({ ingreso: null, ingresos: 0 });
      expect(buscarUsuarioPorSam).not.toHaveBeenCalled();
    });

    // Y el conteo tampoco se infla: sale del MISMO WHERE sin ampliar, así que
    // la advertencia de «más de un ingreso» sigue significando lo que decía.
    test('el conteo `ingresos` sale del WHERE sin ampliar', async () => {
      db.query
        .mockResolvedValueOnce([[{ id: 612 }]])
        .mockResolvedValueOnce([[{
          registrado_at: '2026-12-10 20:37', registrado_por: 'LBAUTISTA',
          inconsistente: 0, inconsistencia_tipo: null,
          motivo_codigo: 'SERES_QUERIDOS', motivo_nombre: 'Seres queridos',
          compartido: 0, ingresos: 1,
        }]]);
      buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Luis Bautista' });

      const res = resFalso();
      await ingresoPorteria({ params: { id: '612' } }, res, e => { throw e });

      // La 612 tiene además el INGRESO 929 de su exequia 558, y el conteo sigue
      // en 1: ese evento no es un ingreso del Ser Querido.
      expect(res.cuerpo.ingresos).toBe(1);
      expect(res.cuerpo.ingreso.registrado_at).toBe('2026-12-10 20:37');
      expect(db.query.mock.calls[1][0]).not.toMatch(/exequias/);
    });

    // La red de seguridad contra la «unificación» futura: las dos consultas
    // comparten el fragmento base y SOLO el F-90 lo amplía. Si alguien mete la
    // rama de exequia en EVENTO_ES_DE_LA_ASISTENCIA «para que las tres queden
    // iguales», esta prueba cae antes que la pantalla.
    test('el F-90 amplía y los otros dos no, sobre el mismo fragmento base', async () => {
      db.query
        .mockResolvedValueOnce([[{ id: 639 }]])
        .mockResolvedValueOnce([[]]);
      await eventosPorteria({ params: { id: '639' } }, resFalso(), e => { throw e });
      const [sqlF90] = db.query.mock.calls[1];

      db.query.mockReset();
      db.query.mockResolvedValueOnce([[{ hay: 0 }]]);
      await tieneIngresoPorteria('639');
      const [sqlPorton] = db.query.mock.calls[0];

      db.query.mockReset();
      db.query
        .mockResolvedValueOnce([[{ id: 639 }]])
        .mockResolvedValueOnce([[]]);
      await ingresoPorteria({ params: { id: '639' } }, resFalso(), e => { throw e });
      const [sqlF01] = db.query.mock.calls[1];

      // El fragmento base es textualmente el mismo en los tres.
      const BASE = /e\.asistencia_id = \?[\s\S]*JSON_TABLE\(e\.referencia_snapshot, '\$\.asistencias\[\*\]'[\s\S]*ja\.asistencia_id = \?/;
      for (const sql of [sqlF90, sqlPorton, sqlF01]) expect(sql).toMatch(BASE);

      // Y la rama de exequia vive SOLO en el F-90.
      expect(sqlF90).toMatch(/FROM exequias x/);
      expect(sqlPorton).not.toMatch(/exequias/);
      expect(sqlF01).not.toMatch(/exequias/);
    });
  });
});
