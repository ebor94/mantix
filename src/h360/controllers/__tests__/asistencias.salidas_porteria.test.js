// F-90: el registro de portería de las SALIDAS del caso — cuándo salió el
// vehículo, con qué placa, quién conducía y quién registró la salida.
//
// Lo que tiene que quedar clavado: que es una lista y no un dato único (medido:
// 6 casos con dos salidas), que salgan en el orden en que ocurrieron, que la
// hora no se corra al salir (el pool no usa dateStrings y un DATETIME suelto se
// serializa en UTC), que una salida anulada no se muestre, que un caso sin
// salidas no sea un error, y que LDAP —lento, caído o sin el usuario— no tumbe
// la pantalla ni se consulte dos veces por el mismo portero.

jest.mock('../../config/db', () => ({ query: jest.fn(), getConnection: jest.fn() }));
jest.mock('../../services/ldap.service', () => ({ buscarUsuarioPorSam: jest.fn() }));

const db = require('../../config/db');
const { buscarUsuarioPorSam } = require('../../services/ldap.service');
const { salidasPorteria, CACHE_NOMBRES_PORTERIA } = require('../asistencias.controller');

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
// DATE_FORMAT. Los valores son los que de verdad trae producción —placa y
// conductor en las 41 salidas, kilometraje y observaciones en la mayoría.
function salida(extra = {}) {
  return {
    registrado_at:    '2026-11-30 14:30',
    registrado_por:   'LBAUTISTA',
    placa:            'WGY123',
    conductor_nombre: 'Luis Gómez',
    empresa:          null,
    kilometraje:      184523,
    observaciones:    'Sale a la iglesia San José',
    inconsistente:    0,
    inconsistencia_tipo: null,
    motivo_codigo:    'SERES_QUERIDOS',
    motivo_nombre:    'Seres queridos',
    ...extra,
  };
}

beforeEach(() => {
  db.query.mockReset();
  buscarUsuarioPorSam.mockReset();
  // El caché vive en el módulo: sin vaciarlo, una prueba hereda el nombre que
  // resolvió la anterior y la del caché pasaría sin probar nada.
  CACHE_NOMBRES_PORTERIA.clear();
});

describe('salidasPorteria', () => {
  test('asistencia que no existe: 404 y no se consulta portería', async () => {
    db.query.mockResolvedValueOnce([[]]);
    const res = resFalso();
    await salidasPorteria({ params: { id: '999' } }, res, e => { throw e });

    expect(res.codigo).toBe(404);
    expect(res.cuerpo).toEqual({ mensaje: 'Asistencia no encontrada' });
    expect(db.query).toHaveBeenCalledTimes(1);
    expect(buscarUsuarioPorSam).not.toHaveBeenCalled();
  });

  // La mayoría de los casos no tiene ningún evento de portería (41 salidas en
  // ~500 asistencias). No es un error: se devuelve la lista vacía y el F-90 no
  // pinta el bloque.
  test('caso sin salidas: lista vacía, no error', async () => {
    db.query
      .mockResolvedValueOnce([[{ id: 351 }]])
      .mockResolvedValueOnce([[]]);
    const res = resFalso();
    const next = jest.fn();
    await salidasPorteria({ params: { id: '351' } }, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.codigo).toBe(200);
    expect(res.cuerpo).toEqual({ salidas: [] });
    // Sin salidas no hay a quién resolver: no se gasta un bind LDAP.
    expect(buscarUsuarioPorSam).not.toHaveBeenCalled();
  });

  test('una salida: devuelve todos los campos y el nombre resuelto', async () => {
    db.query
      .mockResolvedValueOnce([[{ id: 351 }]])
      .mockResolvedValueOnce([[salida()]]);
    buscarUsuarioPorSam.mockResolvedValue({ usuario: 'LBAUTISTA', nombre: 'Luis Bautista' });

    const res = resFalso();
    await salidasPorteria({ params: { id: '351' } }, res, e => { throw e });

    expect(res.codigo).toBe(200);
    expect(res.cuerpo).toEqual({
      salidas: [{
        registrado_at:     '2026-11-30 14:30',
        registrado_por:    'LBAUTISTA',
        registrado_nombre: 'Luis Bautista',
        placa:             'WGY123',
        conductor_nombre:  'Luis Gómez',
        empresa:           null,
        kilometraje:       184523,
        observaciones:     'Sale a la iglesia San José',
        inconsistente:     0,
        inconsistencia_tipo: null,
        motivo_codigo:     'SERES_QUERIDOS',
        motivo_nombre:     'Seres queridos',
      }],
    });
  });

  // Medido: 6 casos tienen dos salidas. Es una lista, no un campo único, y el
  // orden es el que tengan que haber ocurrido: la primera salida arriba.
  test('dos salidas: las dos, en orden ascendente', async () => {
    db.query
      .mockResolvedValueOnce([[{ id: 351 }]])
      .mockResolvedValueOnce([[
        salida({ registrado_at: '2026-11-30 08:05', placa: 'WGY123' }),
        salida({ registrado_at: '2026-11-30 15:40', placa: 'KNM987', registrado_por: 'LMENDOZA' }),
      ]]);
    buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Quien sea' });

    const res = resFalso();
    await salidasPorteria({ params: { id: '351' } }, res, e => { throw e });

    expect(res.cuerpo.salidas).toHaveLength(2);
    expect(res.cuerpo.salidas.map(s => s.registrado_at))
      .toEqual(['2026-11-30 08:05', '2026-11-30 15:40']);
    expect(res.cuerpo.salidas.map(s => s.placa)).toEqual(['WGY123', 'KNM987']);

    // El orden lo decide la base, no el controlador: si se pierde, la pantalla
    // mostraría la segunda salida como la primera del caso.
    const [sql] = db.query.mock.calls[1];
    expect(sql).toMatch(/ORDER BY e\.registrado_at ASC, e\.id ASC/);
    // Y no se recorta la lista: con LIMIT se perderían las segundas salidas.
    expect(sql).not.toMatch(/LIMIT/);
  });

  // Hay 1 anulada en producción: una salida anulada no ocurrió, y mostrarla
  // sería contarle a la familia un viaje que portería ya corrigió.
  test('las anuladas se excluyen en la consulta', async () => {
    db.query
      .mockResolvedValueOnce([[{ id: 351 }]])
      .mockResolvedValueOnce([[]]);
    const res = resFalso();
    await salidasPorteria({ params: { id: '351' } }, res, e => { throw e });

    const [sql, params] = db.query.mock.calls[1];
    expect(sql).toMatch(/e\.anulado = 0/);
    expect(sql).toMatch(/e\.sentido = 'SALIDA'/);
    // Dos placeholders, el mismo id: uno para `asistencia_id` y otro para la
    // lista del JSON de un registro compartido.
    expect(params).toEqual(['351', '351']);
    // Con su única salida anulada, el caso queda sin nada que mostrar.
    expect(res.cuerpo).toEqual({ salidas: [] });
  });

  // Los tres motivos que aparecen son de ser querido, así que no se filtra por
  // motivo: filtrar escondería las 8 salidas de traslado y tercerizada. El
  // código viaja para que la pantalla nombre el motivo cuando no es el común.
  test('no se filtra por motivo y el motivo viaja tal como lo da la base', async () => {
    db.query
      .mockResolvedValueOnce([[{ id: 352 }]])
      .mockResolvedValueOnce([[salida({
        motivo_codigo: 'TRASLADO_SERES_QUERIDOS',
        motivo_nombre: 'Traslado de seres queridos',
      })]]);
    buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Luis Bautista' });

    const res = resFalso();
    await salidasPorteria({ params: { id: '352' } }, res, e => { throw e });

    expect(res.cuerpo.salidas[0].motivo_codigo).toBe('TRASLADO_SERES_QUERIDOS');
    expect(res.cuerpo.salidas[0].motivo_nombre).toBe('Traslado de seres queridos');
    const [sql] = db.query.mock.calls[1];
    expect(sql).not.toMatch(/m\.codigo\s*=/);
    expect(sql).not.toMatch(/motivo_id\s*=\s*\?/);
  });

  // exequia_id está en NULL en las 41 salidas: no hay con qué emparejar una
  // salida a una exequia. Si alguna vez se agrupara por ahí, todas caerían en
  // el mismo montón «sin exequia» o se inventaría un vínculo que no existe.
  test('no se agrupa ni se filtra por exequia', async () => {
    db.query
      .mockResolvedValueOnce([[{ id: 351 }]])
      .mockResolvedValueOnce([[salida()]]);
    buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Luis Bautista' });
    await salidasPorteria({ params: { id: '351' } }, resFalso(), e => { throw e });

    const [sql] = db.query.mock.calls[1];
    expect(sql).not.toMatch(/exequia_id/);
    expect(sql).not.toMatch(/GROUP BY/);
  });

  // No se usa la vista v_por_movimientos del módulo de portería (que ya filtra
  // los anulados) porque no expone asistencia_id: se leerían las salidas de
  // otro caso o ninguna.
  test('se lee por_eventos, no la vista del módulo', async () => {
    db.query
      .mockResolvedValueOnce([[{ id: 351 }]])
      .mockResolvedValueOnce([[salida()]]);
    buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Luis Bautista' });
    await salidasPorteria({ params: { id: '351' } }, resFalso(), e => { throw e });

    const [sql] = db.query.mock.calls[1];
    expect(sql).toMatch(/FROM por_eventos e/);
    expect(sql).toMatch(/JOIN por_motivos m ON m\.id = e\.motivo_id/);
    expect(sql).not.toMatch(/v_por_movimientos/);
  });

  // registrado_at es un DATETIME y el pool no usa dateStrings: devuelto como
  // objeto, Express lo serializa en UTC y una salida de las 14:30 llegaría como
  // 19:30Z — la pantalla mostraría la hora corrida, o el día anterior si fue de
  // madrugada. Por eso se formatea en SQL.
  test('la fecha y hora se formatean en SQL, no se mandan como Date', async () => {
    db.query
      .mockResolvedValueOnce([[{ id: 351 }]])
      .mockResolvedValueOnce([[salida()]]);
    buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Luis Bautista' });
    const res = resFalso();
    await salidasPorteria({ params: { id: '351' } }, res, e => { throw e });

    const [sql] = db.query.mock.calls[1];
    expect(sql).toMatch(/DATE_FORMAT\(e\.registrado_at, '%Y-%m-%d %H:%i'\) AS registrado_at/);
    // Y lo que sale es la cadena de la base, no un Date ni un ISO con zona.
    expect(res.cuerpo.salidas[0].registrado_at).toBe('2026-11-30 14:30');
    expect(typeof res.cuerpo.salidas[0].registrado_at).toBe('string');
  });

  // Hay 3 salidas marcadas inconsistentes: portería detectó algo raro (salió un
  // vehículo que ya estaba afuera). La marca viaja para que la pantalla la
  // muestre; esconderla no ayuda a nadie.
  test('la marca de inconsistente y su tipo viajan a la pantalla', async () => {
    db.query
      .mockResolvedValueOnce([[{ id: 351 }]])
      .mockResolvedValueOnce([[salida({
        inconsistente: 1,
        inconsistencia_tipo: 'SALIDA_ESTANDO_FUERA',
      })]]);
    buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Luis Bautista' });

    const res = resFalso();
    await salidasPorteria({ params: { id: '351' } }, res, e => { throw e });

    expect(res.cuerpo.salidas[0].inconsistente).toBe(1);
    expect(res.cuerpo.salidas[0].inconsistencia_tipo).toBe('SALIDA_ESTANDO_FUERA');
  });

  // referencia_texto está vacía en las 41 salidas: el módulo no la llena. Si se
  // pidiera, la pantalla tendría una columna que siempre dice «—».
  test('no se pide referencia_texto, que nunca se llena', async () => {
    db.query
      .mockResolvedValueOnce([[{ id: 351 }]])
      .mockResolvedValueOnce([[salida()]]);
    buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Luis Bautista' });
    const res = resFalso();
    await salidasPorteria({ params: { id: '351' } }, res, e => { throw e });

    expect(db.query.mock.calls[1][0]).not.toMatch(/referencia_texto/);
    expect(res.cuerpo.salidas[0]).not.toHaveProperty('referencia_texto');
  });

  // Mejor mostrar «JSERRANO» que un hueco: el usuario de AD es lo que ya se ve
  // en el módulo de portería y alcanza para saber a quién preguntarle.
  test('LDAP que no encuentra al usuario: cae al usuario de AD', async () => {
    db.query
      .mockResolvedValueOnce([[{ id: 351 }]])
      .mockResolvedValueOnce([[salida({ registrado_por: 'JSERRANO' })]]);
    buscarUsuarioPorSam.mockResolvedValue(null);

    const res = resFalso();
    await salidasPorteria({ params: { id: '351' } }, res, e => { throw e });

    expect(res.codigo).toBe(200);
    expect(res.cuerpo.salidas[0].registrado_nombre).toBe('JSERRANO');
    expect(res.cuerpo.salidas[0].registrado_por).toBe('JSERRANO');
  });

  // El directorio caído no puede tumbar el F-90: es la razón de que este dato
  // viaje en su propio endpoint y no dentro del detalle de la asistencia.
  test('LDAP que falla: responde igual, con el usuario de AD', async () => {
    db.query
      .mockResolvedValueOnce([[{ id: 351 }]])
      .mockResolvedValueOnce([[salida({ registrado_por: 'LMENDOZA' })]]);
    buscarUsuarioPorSam.mockRejectedValue(new Error('ETIMEDOUT'));

    const res = resFalso();
    const next = jest.fn();
    await salidasPorteria({ params: { id: '351' } }, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.codigo).toBe(200);
    expect(res.cuerpo.salidas[0].registrado_nombre).toBe('LMENDOZA');
  });

  // Son un puñado de porteros y su nombre no cambia: cada consulta hace un bind
  // LDAP completo. Las dos salidas de un caso las registra casi siempre el
  // mismo portero, así que repetir el bind por cada fila es costo puro.
  test('el caché no repite la consulta LDAP para el mismo portero', async () => {
    db.query
      .mockResolvedValueOnce([[{ id: 351 }]])
      .mockResolvedValueOnce([[
        salida({ registrado_at: '2026-11-30 08:05', registrado_por: 'BORTEGA' }),
        salida({ registrado_at: '2026-11-30 15:40', registrado_por: 'BORTEGA' }),
      ]])
      .mockResolvedValueOnce([[{ id: 420 }]])
      .mockResolvedValueOnce([[salida({ registrado_por: 'BORTEGA' })]]);
    buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Brandon Ortega' });

    const primera = resFalso();
    await salidasPorteria({ params: { id: '351' } }, primera, e => { throw e });
    const segunda = resFalso();
    await salidasPorteria({ params: { id: '420' } }, segunda, e => { throw e });

    expect(primera.cuerpo.salidas.map(s => s.registrado_nombre))
      .toEqual(['Brandon Ortega', 'Brandon Ortega']);
    expect(segunda.cuerpo.salidas[0].registrado_nombre).toBe('Brandon Ortega');
    // Dos filas en una petición y otra en la siguiente: un solo bind en total.
    expect(buscarUsuarioPorSam).toHaveBeenCalledTimes(1);
  });

  // Dos porteros distintos sí son dos binds: el caché ahorra repeticiones, no
  // debe devolver el nombre de otro.
  test('dos porteros distintos: cada uno con su nombre', async () => {
    db.query
      .mockResolvedValueOnce([[{ id: 351 }]])
      .mockResolvedValueOnce([[
        salida({ registrado_at: '2026-11-30 08:05', registrado_por: 'LBAUTISTA' }),
        salida({ registrado_at: '2026-11-30 15:40', registrado_por: 'LMENDOZA' }),
      ]]);
    buscarUsuarioPorSam.mockImplementation(async sam =>
      ({ LBAUTISTA: { nombre: 'Luis Bautista' }, LMENDOZA: { nombre: 'Lina Mendoza' } }[sam] || null));

    const res = resFalso();
    await salidasPorteria({ params: { id: '351' } }, res, e => { throw e });

    expect(res.cuerpo.salidas.map(s => s.registrado_nombre))
      .toEqual(['Luis Bautista', 'Lina Mendoza']);
    expect(buscarUsuarioPorSam).toHaveBeenCalledTimes(2);
  });

  // La asistencia se consulta por el id de la URL y las salidas por el mismo
  // id: nadie se trae las salidas de un caso ajeno pasando otro parámetro.
  test('las salidas se buscan por el id de la asistencia de la URL', async () => {
    db.query
      .mockResolvedValueOnce([[{ id: 351 }]])
      .mockResolvedValueOnce([[salida()]]);
    buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Luis Bautista' });

    await salidasPorteria(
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
    await salidasPorteria({ params: { id: '351' } }, resFalso(), next);

    expect(next).toHaveBeenCalledWith(expect.objectContaining({ message: 'ER_NO_SUCH_TABLE' }));
  });

  // El endpoint hermano /ingreso-porteria ya está desplegado y la pantalla lo
  // usa: este no puede haberle cambiado el contrato de paso.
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
    expect(db.query.mock.calls[1][0]).toMatch(/e\.sentido = 'INGRESO'/);
  });

  // ── Vehículo compartido ──────────────────────────────────────────────────
  //
  // Portería puede llevar a varios Seres Queridos en UN evento (hasta 10 según
  // su openapi.yaml): `asistencia_id` guarda al primero y los demás van a
  // `referencia_snapshot.$.asistencias[].id` (migración 010 de Portería). Si
  // esta consulta mirara solo `asistencia_id`, el F-90 del segundo Ser Querido
  // saldría sin el bloque de portería: el vehículo que lo llevó existe y está
  // registrado, pero su caso no lo veía.
  describe('registro compartido: varios Seres Queridos en un evento', () => {
    test('el WHERE mira asistencia_id Y la lista del JSON, con el id parametrizado', async () => {
      db.query
        .mockResolvedValueOnce([[{ id: 351 }]])
        .mockResolvedValueOnce([[]]);
      await salidasPorteria({ params: { id: '351' } }, resFalso(), e => { throw e });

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
      // Y no se pierde ningún filtro al ampliar el WHERE: el sentido es lo que
      // separa este bloque del renglón de ingreso del F-01.
      expect(sql).toMatch(/e\.sentido = 'SALIDA'/);
      expect(sql).toMatch(/e\.anulado = 0/);
      expect(sql).not.toMatch(/INGRESO/);
    });

    // El Ser Querido que está en `asistencia_id` sigue viéndose igual: es el
    // caso de las 41 salidas que hay hoy en producción.
    test('reconoce al que está en asistencia_id', async () => {
      db.query
        .mockResolvedValueOnce([[{ id: 351 }]])
        .mockResolvedValueOnce([[salida()]]);
      buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Luis Bautista' });

      const res = resFalso();
      await salidasPorteria({ params: { id: '351' } }, res, e => { throw e });

      expect(res.cuerpo.salidas).toHaveLength(1);
      expect(res.cuerpo.salidas[0].placa).toBe('WGY123');
    });

    // El segundo del vehículo: la base lo devuelve porque su id está en el
    // JSON, y el F-90 lista sus salidas como las de cualquier otro caso. Van
    // las dos del mismo vehículo, en el orden en que ocurrieron.
    test('reconoce al que está solo en la lista del JSON', async () => {
      db.query
        .mockResolvedValueOnce([[{ id: 352 }]])
        .mockResolvedValueOnce([[
          salida({ registrado_at: '2026-11-30 08:05', placa: 'UDX027' }),
          salida({ registrado_at: '2026-11-30 15:40', placa: 'UDX027' }),
        ]]);
      buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Luis Bautista' });

      const res = resFalso();
      await salidasPorteria({ params: { id: '352' } }, res, e => { throw e });

      expect(res.codigo).toBe(200);
      expect(res.cuerpo.salidas.map(s => s.registrado_at))
        .toEqual(['2026-11-30 08:05', '2026-11-30 15:40']);
      // La forma de la respuesta no cambia: el frontend desplegado consume
      // { salidas }.
      expect(Object.keys(res.cuerpo)).toEqual(['salidas']);
    });

    // Un caso que no está ni en `asistencia_id` ni en el JSON de ningún evento
    // sigue sin salidas: ampliar el WHERE no puede volverse un colador que le
    // regale las salidas de otro caso.
    test('no reconoce a quien no está en ninguno de los dos', async () => {
      db.query
        .mockResolvedValueOnce([[{ id: 777 }]])
        .mockResolvedValueOnce([[]]);
      const res = resFalso();
      await salidasPorteria({ params: { id: '777' } }, res, e => { throw e });

      expect(res.codigo).toBe(200);
      expect(res.cuerpo).toEqual({ salidas: [] });
      expect(buscarUsuarioPorSam).not.toHaveBeenCalled();
    });

    // `referencia_snapshot` es nullable y hoy está en NULL en 210 de los 341
    // eventos: la consulta no se puede romper ni descartar esas filas.
    test('referencia_snapshot NULL no rompe ni esconde las salidas', async () => {
      db.query
        .mockResolvedValueOnce([[{ id: 351 }]])
        .mockResolvedValueOnce([[salida()]]);
      buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Luis Bautista' });

      const res = resFalso();
      const next = jest.fn();
      await salidasPorteria({ params: { id: '351' } }, res, next);

      expect(next).not.toHaveBeenCalled();
      expect(res.cuerpo.salidas).toHaveLength(1);
      // JSON_TABLE sobre un snapshot NULL no produce filas: el EXISTS vale 0 y
      // el OR deja pasar la fila por `asistencia_id`, sin NULL de por medio.
      expect(db.query.mock.calls[1][0]).toMatch(/OR EXISTS\(SELECT 1/);
    });
  });
});
