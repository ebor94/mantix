// F-01: «Ingreso Ser Querido» — el evento de portería con que entró el ser
// querido, y quién lo registró.
//
// Lo que tiene que quedar clavado: que la hora no se corra al salir (el pool no
// usa dateStrings y un DATETIME suelto se serializa en UTC), que un evento
// anulado no cuente como ingreso, que con varios ingresos se muestre el real y
// se diga cuántos hay, y que LDAP —lento, caído o sin el usuario— no tumbe la
// pantalla ni se consulte dos veces por el mismo portero.

jest.mock('../../config/db', () => ({ query: jest.fn(), getConnection: jest.fn() }));
jest.mock('../../services/ldap.service', () => ({ buscarUsuarioPorSam: jest.fn() }));

const db = require('../../config/db');
const { buscarUsuarioPorSam } = require('../../services/ldap.service');
const { ingresoPorteria, CACHE_NOMBRES_PORTERIA } = require('../asistencias.controller');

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
// DATE_FORMAT, el conteo por COUNT(*) OVER () y `compartido` como el 0/1 que
// da MySQL para un booleano.
function evento(extra = {}) {
  return {
    registrado_at:  '2026-11-30 14:30',
    registrado_por: 'LBAUTISTA',
    inconsistente:  0,
    inconsistencia_tipo: null,
    motivo_codigo:  'SERES_QUERIDOS',
    motivo_nombre:  'Seres queridos',
    compartido:     0,
    ingresos:       1,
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

describe('ingresoPorteria', () => {
  test('asistencia que no existe: 404 y no se consulta portería', async () => {
    db.query.mockResolvedValueOnce([[]]);
    const res = resFalso();
    await ingresoPorteria({ params: { id: '999' } }, res, e => { throw e });

    expect(res.codigo).toBe(404);
    expect(db.query).toHaveBeenCalledTimes(1);
    expect(buscarUsuarioPorSam).not.toHaveBeenCalled();
  });

  // El ser querido todavía no llegó, o llegó antes de que existiera el módulo
  // de portería. No es un error: el F-01 esconde el renglón y sigue abriendo.
  test('sin evento de portería: respuesta vacía, no error', async () => {
    db.query
      .mockResolvedValueOnce([[{ id: 351 }]])
      .mockResolvedValueOnce([[]]);
    const res = resFalso();
    await ingresoPorteria({ params: { id: '351' } }, res, e => { throw e });

    expect(res.codigo).toBe(200);
    expect(res.cuerpo).toEqual({ ingreso: null, ingresos: 0 });
    // Sin evento no hay a quién resolver: no se gasta un bind LDAP.
    expect(buscarUsuarioPorSam).not.toHaveBeenCalled();
  });

  test('un evento: devuelve la fecha formateada y el nombre resuelto', async () => {
    db.query
      .mockResolvedValueOnce([[{ id: 351 }]])
      .mockResolvedValueOnce([[evento()]]);
    buscarUsuarioPorSam.mockResolvedValue({ usuario: 'LBAUTISTA', nombre: 'Luis Bautista' });

    const res = resFalso();
    await ingresoPorteria({ params: { id: '351' } }, res, e => { throw e });

    expect(res.codigo).toBe(200);
    expect(res.cuerpo).toEqual({
      ingreso: {
        registrado_at:  '2026-11-30 14:30',
        registrado_por: 'LBAUTISTA',
        registrado_nombre: 'Luis Bautista',
        motivo_codigo:  'SERES_QUERIDOS',
        motivo_nombre:  'Seres queridos',
        inconsistente:  0,
        inconsistencia_tipo: null,
        compartido:     false,
      },
      ingresos: 1,
    });
  });

  // El motivo se devuelve aunque no se filtre por él: distinguir la
  // tercerizada es contexto para quien sigue el caso.
  test('el motivo viaja tal como lo da la base', async () => {
    db.query
      .mockResolvedValueOnce([[{ id: 352 }]])
      .mockResolvedValueOnce([[evento({
        motivo_codigo: 'SERES_QUERIDOS_TERCERIZADA',
        motivo_nombre: 'Seres queridos (tercerizada)',
      })]]);
    buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Luis Bautista' });

    const res = resFalso();
    await ingresoPorteria({ params: { id: '352' } }, res, e => { throw e });

    expect(res.cuerpo.ingreso.motivo_codigo).toBe('SERES_QUERIDOS_TERCERIZADA');
    expect(res.cuerpo.ingreso.motivo_nombre).toBe('Seres queridos (tercerizada)');
  });

  // Medido en producción: hay asistencias con dos INGRESO, y dos de esos
  // eventos están marcados inconsistentes. Se muestra el más antiguo, que es
  // el ingreso real, y se dice cuántos hay para que la pantalla lo advierta en
  // vez de esconder la anomalía.
  test('dos eventos: el más antiguo y el conteo correcto', async () => {
    db.query
      .mockResolvedValueOnce([[{ id: 351 }]])
      .mockResolvedValueOnce([[evento({
        registrado_at: '2026-11-30 08:05',
        inconsistente: 1,
        inconsistencia_tipo: 'INGRESO_ESTANDO_DENTRO',
        ingresos: 2,
      })]]);
    buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Luis Bautista' });

    const res = resFalso();
    await ingresoPorteria({ params: { id: '351' } }, res, e => { throw e });

    expect(res.cuerpo.ingreso.registrado_at).toBe('2026-11-30 08:05');
    expect(res.cuerpo.ingreso.inconsistente).toBe(1);
    expect(res.cuerpo.ingresos).toBe(2);

    // El «más antiguo» lo decide la base, no el controlador: si el orden se
    // pierde, se mostraría un reingreso como la hora de llegada.
    const [sql] = db.query.mock.calls[1];
    expect(sql).toMatch(/ORDER BY e\.registrado_at ASC, e\.id ASC/);
    expect(sql).toMatch(/LIMIT 1/);
    // El conteo sale de la misma consulta: la ventana se calcula antes del
    // LIMIT, así que no hace falta un segundo viaje a la base.
    expect(sql).toMatch(/COUNT\(\*\) OVER \(\) AS ingresos/);
  });

  // Hoy no hay ninguno anulado en producción, pero la columna existe y se va a
  // usar: un ingreso anulado no es un ingreso, y mostrarlo sería decirle a la
  // familia una hora que alguien ya corrigió.
  test('los anulados se excluyen en la consulta', async () => {
    db.query
      .mockResolvedValueOnce([[{ id: 351 }]])
      .mockResolvedValueOnce([[]]);
    const res = resFalso();
    await ingresoPorteria({ params: { id: '351' } }, res, e => { throw e });

    const [sql, params] = db.query.mock.calls[1];
    expect(sql).toMatch(/e\.anulado = 0/);
    expect(sql).toMatch(/e\.sentido = 'INGRESO'/);
    // Dos placeholders, el mismo id: uno para `asistencia_id` y otro para la
    // lista del JSON de un registro compartido.
    expect(params).toEqual(['351', '351']);
    // Con el único evento anulado, la asistencia queda sin ingreso que mostrar.
    expect(res.cuerpo).toEqual({ ingreso: null, ingresos: 0 });
  });

  // No se usa la vista v_por_movimientos del módulo de portería (que ya filtra
  // los anulados) porque no expone asistencia_id: se leería el evento de otro
  // caso o ninguno.
  test('se lee por_eventos, no la vista del módulo', async () => {
    db.query
      .mockResolvedValueOnce([[{ id: 351 }]])
      .mockResolvedValueOnce([[evento()]]);
    buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Luis Bautista' });
    await ingresoPorteria({ params: { id: '351' } }, resFalso(), e => { throw e });

    const [sql] = db.query.mock.calls[1];
    expect(sql).toMatch(/FROM por_eventos e/);
    expect(sql).toMatch(/JOIN por_motivos m ON m\.id = e\.motivo_id/);
    expect(sql).not.toMatch(/v_por_movimientos/);
  });

  // registrado_at es un DATETIME y el pool no usa dateStrings: devuelto como
  // objeto, Express lo serializa en UTC y un ingreso de las 14:30 llegaría como
  // 19:30Z — la pantalla mostraría la hora corrida, o el día anterior si fue de
  // madrugada. Por eso se formatea en SQL.
  test('la fecha y hora se formatean en SQL, no se mandan como Date', async () => {
    db.query
      .mockResolvedValueOnce([[{ id: 351 }]])
      .mockResolvedValueOnce([[evento()]]);
    buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Luis Bautista' });
    await ingresoPorteria({ params: { id: '351' } }, resFalso(), e => { throw e });

    const [sql] = db.query.mock.calls[1];
    expect(sql).toMatch(/DATE_FORMAT\(e\.registrado_at, '%Y-%m-%d %H:%i'\) AS registrado_at/);
  });

  // Mejor mostrar «JSERRANO» que un hueco: el usuario de AD es lo que ya se ve
  // en el módulo de portería y alcanza para saber a quién preguntarle.
  test('LDAP que no encuentra al usuario: cae al usuario de AD', async () => {
    db.query
      .mockResolvedValueOnce([[{ id: 351 }]])
      .mockResolvedValueOnce([[evento({ registrado_por: 'JSERRANO' })]]);
    buscarUsuarioPorSam.mockResolvedValue(null);

    const res = resFalso();
    await ingresoPorteria({ params: { id: '351' } }, res, e => { throw e });

    expect(res.codigo).toBe(200);
    expect(res.cuerpo.ingreso.registrado_nombre).toBe('JSERRANO');
    expect(res.cuerpo.ingreso.registrado_por).toBe('JSERRANO');
  });

  // El directorio caído no puede tumbar el F-01: es la razón de que este dato
  // viaje en su propio endpoint y no dentro del detalle de la asistencia.
  test('LDAP que falla: responde igual, con el usuario de AD', async () => {
    db.query
      .mockResolvedValueOnce([[{ id: 351 }]])
      .mockResolvedValueOnce([[evento({ registrado_por: 'LMENDOZA' })]]);
    buscarUsuarioPorSam.mockRejectedValue(new Error('ETIMEDOUT'));

    const res = resFalso();
    const next = jest.fn();
    await ingresoPorteria({ params: { id: '351' } }, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.codigo).toBe(200);
    expect(res.cuerpo.ingreso.registrado_nombre).toBe('LMENDOZA');
  });

  // Un fallo de LDAP no se cachea a propósito: si se guardara, el usuario
  // crudo se quedaría en pantalla por toda la vida del proceso aunque el
  // directorio volviera a los dos minutos.
  test('el fallo de LDAP no se cachea: el siguiente lo reintenta', async () => {
    db.query
      .mockResolvedValueOnce([[{ id: 351 }]])
      .mockResolvedValueOnce([[evento({ registrado_por: 'LMENDOZA' })]])
      .mockResolvedValueOnce([[{ id: 351 }]])
      .mockResolvedValueOnce([[evento({ registrado_por: 'LMENDOZA' })]]);
    buscarUsuarioPorSam
      .mockRejectedValueOnce(new Error('ETIMEDOUT'))
      .mockResolvedValueOnce({ nombre: 'Lina Mendoza' });

    const primera = resFalso();
    await ingresoPorteria({ params: { id: '351' } }, primera, e => { throw e });
    const segunda = resFalso();
    await ingresoPorteria({ params: { id: '351' } }, segunda, e => { throw e });

    expect(primera.cuerpo.ingreso.registrado_nombre).toBe('LMENDOZA');
    expect(segunda.cuerpo.ingreso.registrado_nombre).toBe('Lina Mendoza');
    expect(buscarUsuarioPorSam).toHaveBeenCalledTimes(2);
  });

  // Son un puñado de porteros y su nombre no cambia: cada consulta hace un bind
  // LDAP completo, y repetirlo en cada apertura del F-01 es costo puro.
  test('el caché no repite la consulta LDAP para el mismo usuario', async () => {
    db.query
      .mockResolvedValueOnce([[{ id: 351 }]])
      .mockResolvedValueOnce([[evento({ registrado_por: 'BORTEGA' })]])
      .mockResolvedValueOnce([[{ id: 420 }]])
      .mockResolvedValueOnce([[evento({ registrado_por: 'BORTEGA' })]]);
    buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Brandon Ortega' });

    const primera = resFalso();
    await ingresoPorteria({ params: { id: '351' } }, primera, e => { throw e });
    const segunda = resFalso();
    await ingresoPorteria({ params: { id: '420' } }, segunda, e => { throw e });

    expect(primera.cuerpo.ingreso.registrado_nombre).toBe('Brandon Ortega');
    expect(segunda.cuerpo.ingreso.registrado_nombre).toBe('Brandon Ortega');
    expect(buscarUsuarioPorSam).toHaveBeenCalledTimes(1);
  });

  // registrado_por guarda el usuario en mayúsculas, pero el caché no puede
  // depender de eso: dos grafías del mismo portero serían dos binds.
  test('el caché no distingue mayúsculas del usuario', async () => {
    db.query
      .mockResolvedValueOnce([[{ id: 351 }]])
      .mockResolvedValueOnce([[evento({ registrado_por: 'JSANCHEZ' })]])
      .mockResolvedValueOnce([[{ id: 420 }]])
      .mockResolvedValueOnce([[evento({ registrado_por: 'jsanchez' })]]);
    buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Julián Sánchez' });

    await ingresoPorteria({ params: { id: '351' } }, resFalso(), e => { throw e });
    const segunda = resFalso();
    await ingresoPorteria({ params: { id: '420' } }, segunda, e => { throw e });

    expect(segunda.cuerpo.ingreso.registrado_nombre).toBe('Julián Sánchez');
    expect(buscarUsuarioPorSam).toHaveBeenCalledTimes(1);
  });

  // La asistencia se consulta por el id de la URL y el evento por el mismo id:
  // nadie se trae el ingreso de un caso ajeno pasando otro parámetro.
  test('el evento se busca por el id de la asistencia de la URL', async () => {
    db.query
      .mockResolvedValueOnce([[{ id: 351 }]])
      .mockResolvedValueOnce([[evento()]]);
    buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Luis Bautista' });

    await ingresoPorteria(
      { params: { id: '351' }, query: { asistencia_id: '999' }, body: { asistencia_id: '999' } },
      resFalso(), e => { throw e });

    expect(db.query.mock.calls[0][1]).toEqual(['351']);
    expect(db.query.mock.calls[1][1]).toEqual(['351', '351']);
  });

  test('un fallo de la base va al manejador de errores, no se traga', async () => {
    db.query.mockRejectedValueOnce(new Error('ER_NO_SUCH_TABLE'));
    const next = jest.fn();
    await ingresoPorteria({ params: { id: '351' } }, resFalso(), next);

    expect(next).toHaveBeenCalledWith(expect.objectContaining({ message: 'ER_NO_SUCH_TABLE' }));
  });

  // ── Vehículo compartido ──────────────────────────────────────────────────
  //
  // Portería puede meter a varios Seres Queridos en UN evento (hasta 10 según
  // su openapi.yaml): `asistencia_id` guarda al primero y los demás van a
  // `referencia_snapshot.$.asistencias[].id` (migración 010 de Portería). Si
  // esta consulta mirara solo `asistencia_id`, al segundo Ser Querido del
  // vehículo le faltaría el renglón del F-01 y su familia se quedaría sin la
  // hora de llegada, con el evento registrado y todo.
  describe('registro compartido: varios Seres Queridos en un evento', () => {
    test('el WHERE mira asistencia_id Y la lista del JSON, con el id parametrizado', async () => {
      db.query
        .mockResolvedValueOnce([[{ id: 351 }]])
        .mockResolvedValueOnce([[]]);
      await ingresoPorteria({ params: { id: '351' } }, resFalso(), e => { throw e });

      const [sql, params] = db.query.mock.calls[1];
      expect(sql).toMatch(/e\.asistencia_id = \?/);
      // JSON_TABLE y no JSON_CONTAINS: con snapshot NULL o sin la clave
      // `asistencias`, JSON_CONTAINS devuelve NULL en vez de 0, y obliga a
      // CAST(? AS JSON), que con un id no numérico revienta la consulta.
      expect(sql).toMatch(/JSON_TABLE\(e\.referencia_snapshot, '\$\.asistencias\[\*\]'/);
      expect(sql).toMatch(/COLUMNS \(asistencia_id BIGINT PATH '\$\.id'\)/);
      expect(sql).not.toMatch(/JSON_CONTAINS/);
      // El id va siempre por placeholder: nunca interpolado en el texto.
      expect(sql).not.toMatch(/351/);
      expect(params).toEqual(['351', '351']);
      // Y no se pierde ningún filtro al ampliar el WHERE.
      expect(sql).toMatch(/e\.sentido = 'INGRESO'/);
      expect(sql).toMatch(/e\.anulado = 0/);
    });

    // El Ser Querido que está en `asistencia_id` sigue viéndose igual: es el
    // caso de los 160 ingresos que hay hoy en producción.
    test('reconoce al que está en asistencia_id', async () => {
      db.query
        .mockResolvedValueOnce([[{ id: 351 }]])
        .mockResolvedValueOnce([[evento()]]);
      buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Luis Bautista' });

      const res = resFalso();
      await ingresoPorteria({ params: { id: '351' } }, res, e => { throw e });

      expect(res.cuerpo.ingreso.registrado_at).toBe('2026-11-30 14:30');
      expect(res.cuerpo.ingreso.compartido).toBe(false);
      expect(res.cuerpo.ingresos).toBe(1);
    });

    // El segundo del vehículo: la base lo devuelve porque su id está en el
    // JSON, y el controlador lo muestra igual que a cualquier otro.
    test('reconoce al que está solo en la lista del JSON, y lo marca compartido', async () => {
      db.query
        .mockResolvedValueOnce([[{ id: 352 }]])
        .mockResolvedValueOnce([[evento({ compartido: 1 })]]);
      buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Luis Bautista' });

      const res = resFalso();
      await ingresoPorteria({ params: { id: '352' } }, res, e => { throw e });

      expect(res.codigo).toBe(200);
      expect(res.cuerpo.ingreso.registrado_at).toBe('2026-11-30 14:30');
      // El renglón del F-01 puede decir «registrado junto a otro Ser Querido»:
      // así nadie se extraña de ver un vehículo que además trajo a alguien más,
      // ni sale a buscar un registro que no falta.
      expect(res.cuerpo.ingreso.compartido).toBe(true);
    });

    // Un caso que no está ni en `asistencia_id` ni en el JSON de ningún evento
    // sigue sin ingreso: ampliar el WHERE no puede volverse un colador que le
    // regale el ingreso de otro caso.
    test('no reconoce a quien no está en ninguno de los dos', async () => {
      db.query
        .mockResolvedValueOnce([[{ id: 777 }]])
        .mockResolvedValueOnce([[]]);
      const res = resFalso();
      await ingresoPorteria({ params: { id: '777' } }, res, e => { throw e });

      expect(res.codigo).toBe(200);
      expect(res.cuerpo).toEqual({ ingreso: null, ingresos: 0 });
      expect(buscarUsuarioPorSam).not.toHaveBeenCalled();
    });

    // `referencia_snapshot` es nullable y hoy está en NULL en 210 de los 341
    // eventos: la consulta no se puede romper ni descartar esas filas.
    test('referencia_snapshot NULL no rompe ni esconde el ingreso', async () => {
      db.query
        .mockResolvedValueOnce([[{ id: 351 }]])
        // Snapshot NULL: JSON_LENGTH da NULL y el COALESCE del SQL lo deja en 0.
        .mockResolvedValueOnce([[evento({ compartido: 0 })]]);
      buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Luis Bautista' });

      const res = resFalso();
      const next = jest.fn();
      await ingresoPorteria({ params: { id: '351' } }, res, next);

      expect(next).not.toHaveBeenCalled();
      expect(res.cuerpo.ingreso.registrado_at).toBe('2026-11-30 14:30');
      expect(res.cuerpo.ingreso.compartido).toBe(false);
      // El COALESCE es lo que evita que un snapshot NULL devuelva compartido:null
      // en el JSON de respuesta, que no es un «no».
      const [sql] = db.query.mock.calls[1];
      expect(sql).toMatch(/COALESCE\(JSON_LENGTH\(e\.referencia_snapshot->'\$\.asistencias'\) > 1, 0\) AS compartido/);
    });

    // Si `compartido` llegara como NULL igual tiene que salir booleano: la
    // pantalla no puede recibir null donde espera sí o no.
    test('compartido nulo sale como false, no como null', async () => {
      db.query
        .mockResolvedValueOnce([[{ id: 351 }]])
        .mockResolvedValueOnce([[evento({ compartido: null })]]);
      buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Luis Bautista' });

      const res = resFalso();
      await ingresoPorteria({ params: { id: '351' } }, res, e => { throw e });

      expect(res.cuerpo.ingreso.compartido).toBe(false);
    });

    // El conteo sale del MISMO WHERE ampliado, así que incluye los ingresos que
    // el Ser Querido tiene por la lista del JSON. Si contara solo los de
    // `asistencia_id` diría «1 ingreso» mientras muestra uno que no contó, y la
    // advertencia de la pantalla se callaría justo cuando hace falta.
    test('el conteo incluye los ingresos que vienen por el JSON', async () => {
      db.query
        .mockResolvedValueOnce([[{ id: 352 }]])
        .mockResolvedValueOnce([[evento({
          registrado_at: '2026-11-30 08:05',
          compartido: 1,
          ingresos: 2,
        })]]);
      buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Luis Bautista' });

      const res = resFalso();
      await ingresoPorteria({ params: { id: '352' } }, res, e => { throw e });

      expect(res.cuerpo.ingresos).toBe(2);
      // El COUNT(*) OVER () va en la misma consulta que el WHERE ampliado: la
      // ventana se calcula después del WHERE y antes del LIMIT.
      const [sql] = db.query.mock.calls[1];
      expect(sql).toMatch(/COUNT\(\*\) OVER \(\) AS ingresos/);
      const posWhere = sql.indexOf('WHERE');
      expect(sql.indexOf('JSON_TABLE')).toBeGreaterThan(posWhere);
      expect(sql.indexOf('LIMIT 1')).toBeGreaterThan(sql.indexOf('JSON_TABLE'));
    });

    // El frontend desplegado consume { ingreso, ingresos } y no se puede
    // cambiar la forma de la respuesta: `compartido` entra DENTRO de `ingreso`.
    test('la forma de la respuesta no cambia', async () => {
      db.query
        .mockResolvedValueOnce([[{ id: 351 }]])
        .mockResolvedValueOnce([[evento({ compartido: 1 })]]);
      buscarUsuarioPorSam.mockResolvedValue({ nombre: 'Luis Bautista' });

      const res = resFalso();
      await ingresoPorteria({ params: { id: '351' } }, res, e => { throw e });

      expect(Object.keys(res.cuerpo).sort()).toEqual(['ingreso', 'ingresos']);
    });
  });
});
