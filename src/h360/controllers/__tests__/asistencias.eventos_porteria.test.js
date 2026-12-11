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
    // Dos placeholders, el mismo id: uno para `asistencia_id` y otro para la
    // lista del JSON de un registro compartido.
    expect(params).toEqual(['351', '351']);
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

  // exequia_id está en NULL en todos los eventos: no hay con qué emparejar un
  // movimiento a una exequia. Si alguna vez se agrupara por ahí, todos caerían
  // en el mismo montón «sin exequia» o se inventaría un vínculo que no existe.
  test('no se agrupa ni se filtra por exequia', async () => {
    db.query
      .mockResolvedValueOnce([[{ id: 351 }]])
      .mockResolvedValueOnce([[evento()]]);
    buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Luis Bautista' });
    await eventosPorteria({ params: { id: '351' } }, resFalso(), e => { throw e });

    const [sql] = db.query.mock.calls[1];
    expect(sql).not.toMatch(/exequia_id/);
    expect(sql).not.toMatch(/GROUP BY/);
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
    expect(db.query.mock.calls[1][1]).toEqual(['351', '351']);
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
      expect(params).toEqual(['351', '351']);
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
});
