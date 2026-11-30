// Cambio de sala de un homenaje.
//
// La sala se fijaba al crear el homenaje y no se volvía a tocar, así que un
// traslado real se arreglaba editando la fila a mano en la base. La sala es el
// dato con el que la gente encuentra a la familia, de modo que lo que estas
// pruebas cuidan no es tanto que el UPDATE corra, sino lo que lo rodea:
//
//  - que el motivo sea obligatorio (sin él nadie sabe después si fue un
//    traslado o un error de dedo),
//  - que el rastro quede escrito ANTES de mover, con la sala anterior dentro
//    del snapshot (si falla el rastro, el homenaje no se mueve),
//  - y que un homenaje ya finalizado no se pueda mover: ahí la velación
//    terminó y cambiar la sala reescribiría dónde ocurrió, que es de donde
//    salen los informes de visitas y el R-22.
//
// Lo que deliberadamente NO se prueba porque no es regla del sistema: mover a
// una sala ocupada. No hay exclusividad de sala (hay salas con dos homenajes
// abiertos); la pantalla advierte y la persona decide.

jest.mock('../../config/db', () => ({ query: jest.fn(), getConnection: jest.fn() }))
jest.mock('../../services/sync_gestion.service', () => ({
  syncFromIngreso: jest.fn(), syncFromVisita: jest.fn(), syncFromSalida: jest.fn(),
}))
jest.mock('../../services/novedades.service', () => ({}))
jest.mock('../asistencias.controller', () => ({
  avanzarPorEvento: jest.fn().mockResolvedValue({ ok: true }),
  rolDelConductor: jest.fn(),
}))

const db = require('../../config/db')
const { cambiarSala } = require('../homenajes_sala.controller')

function resDoble() {
  const r = { codigo: 200, cuerpo: null }
  r.status = c => { r.codigo = c; return r }
  r.json   = b => { r.cuerpo = b; return r }
  return r
}

const reqDoble = (body, params = { id: '42' }) => ({
  params, body,
  user: { usuario: 'TESTER', nombre: 'Tester', rol: 'supervisora' },
})

// El homenaje tal como lo trae la consulta de estado anterior: con los nombres
// y no solo los ids, porque de ahí sale el snapshot.
const HOMENAJE = {
  id: 42,
  sala_id: 5,
  estado: 'ABIERTO',
  sala_codigo: 'S5',
  sala_nombre: 'Sala 5',
  sede_id: 1,
  sede_nombre: 'Los Olivos',
}

// Encadena las respuestas del camino feliz: estado anterior, sala destino,
// INSERT de auditoría, UPDATE y relectura.
function mockCaminoFeliz({ homenaje = HOMENAJE, salaDestino = { id: 11 } } = {}) {
  db.query
    .mockResolvedValueOnce([[homenaje]])                 // SELECT estado anterior
    .mockResolvedValueOnce([[salaDestino]])              // SELECT sala destino
    .mockResolvedValueOnce([{ insertId: 900 }])          // INSERT auditoría
    .mockResolvedValueOnce([{ affectedRows: 1 }])        // UPDATE homenajes_sala
    .mockResolvedValueOnce([[{ ...homenaje, sala_id: 11, sala_nombre: 'Sala 11' }]])
}

// Las consultas que se ejecutaron, para poder afirmar qué se escribió y en qué
// orden sin depender del índice exacto de cada llamada.
const consultas = () => db.query.mock.calls.map(([sql, params]) => ({ sql, params }))
const buscar    = re => consultas().find(q => re.test(q.sql))

beforeEach(() => { db.query.mockReset() })

// ── El cambio que sí se hace ────────────────────────────────────────────────
describe('cambio de sala exitoso', () => {
  test('mueve el homenaje a la sala nueva y responde con la anterior', async () => {
    mockCaminoFeliz()
    const res = resDoble()

    await cambiarSala(reqDoble({ sala_id: 11, motivo: 'Se inundó la sala 5' }), res, e => { throw e })

    expect(res.codigo).toBe(200)
    expect(res.cuerpo.ok).toBe(true)
    expect(res.cuerpo.homenaje.sala_id).toBe(11)
    // La sala de la que salió se devuelve para poder confirmarlo en pantalla:
    // "se movió de la 5 a la 11" y no solo "se guardó".
    expect(res.cuerpo.sala_anterior).toBe('Sala 5')

    const update = buscar(/UPDATE homenajes_sala/i)
    expect(update).toBeDefined()
    expect(update.params).toEqual([11, '42'])
  })

  test('el sala_id que llega como texto se guarda como número', async () => {
    mockCaminoFeliz()
    await cambiarSala(reqDoble({ sala_id: '11', motivo: 'Familia más grande de lo previsto' }),
      resDoble(), e => { throw e })

    expect(buscar(/UPDATE homenajes_sala/i).params[0]).toBe(11)
  })

  test('solo se toca sala_id: ni el estado ni los datos del R-22', async () => {
    mockCaminoFeliz()
    await cambiarSala(reqDoble({ sala_id: 11, motivo: 'Cruce de servicios' }),
      resDoble(), e => { throw e })

    const update = buscar(/UPDATE homenajes_sala/i)
    expect(update.sql).not.toMatch(/estado|ingreso_data|salida_data/i)
  })
})

// ── Lo que rechaza ─────────────────────────────────────────────────────────
describe('lo que no deja hacer', () => {
  test('homenaje que no existe: 404 y no se escribe nada', async () => {
    db.query.mockResolvedValueOnce([[]])
    const res = resDoble()

    await cambiarSala(reqDoble({ sala_id: 11, motivo: 'Traslado' }), res, e => { throw e })

    expect(res.codigo).toBe(404)
    expect(res.cuerpo.mensaje).toMatch(/Homenaje no encontrado/i)
    expect(buscar(/^\s*UPDATE/i)).toBeUndefined()
    expect(buscar(/INSERT INTO homenaje_sala_auditoria/i)).toBeUndefined()
  })

  test('sala que no existe: 404 y el homenaje se queda donde está', async () => {
    db.query
      .mockResolvedValueOnce([[HOMENAJE]])
      .mockResolvedValueOnce([[]])                       // la sala destino no está
    const res = resDoble()

    await cambiarSala(reqDoble({ sala_id: 999, motivo: 'Traslado' }), res, e => { throw e })

    expect(res.codigo).toBe(404)
    expect(res.cuerpo.mensaje).toMatch(/Sala no encontrada/i)
    expect(buscar(/^\s*UPDATE/i)).toBeUndefined()
    expect(buscar(/INSERT INTO homenaje_sala_auditoria/i)).toBeUndefined()
  })

  // El motivo es obligatorio como en el desbloqueo de ingreso/salida: un
  // cambio de sala sin motivo no deja saber después por qué se movió.
  test.each([
    ['ausente', undefined],
    ['vacío',   ''],
    ['espacios', '   '],
    ['saltos de línea', '\n\t '],
  ])('motivo %s: 400 y no se consulta nada', async (_, motivo) => {
    const res = resDoble()

    await cambiarSala(reqDoble({ sala_id: 11, motivo }), res, e => { throw e })

    expect(res.codigo).toBe(400)
    expect(res.cuerpo.campo).toBe('motivo')
    // Rechazar es barato: ni se va a la base a leer el homenaje.
    expect(db.query).not.toHaveBeenCalled()
  })

  test('sin sala_id: 400', async () => {
    const res = resDoble()
    await cambiarSala(reqDoble({ motivo: 'Traslado' }), res, e => { throw e })

    expect(res.codigo).toBe(400)
    expect(res.cuerpo.campo).toBe('sala_id')
    expect(db.query).not.toHaveBeenCalled()
  })

  // Sin esto, "cambiar" a la misma sala dejaría una fila de auditoría con un
  // motivo y un snapshot idénticos al estado actual: ruido que después hace
  // dudar de si el homenaje se movió o no.
  test('la sala nueva tiene que ser distinta de la actual: 400', async () => {
    db.query.mockResolvedValueOnce([[HOMENAJE]])
    const res = resDoble()

    await cambiarSala(reqDoble({ sala_id: 5, motivo: 'Traslado' }), res, e => { throw e })

    expect(res.codigo).toBe(400)
    expect(res.cuerpo.mensaje).toMatch(/ya está en esa sala/i)
    expect(buscar(/INSERT INTO homenaje_sala_auditoria/i)).toBeUndefined()
    expect(buscar(/^\s*UPDATE/i)).toBeUndefined()
  })

  test('misma sala enviada como texto también se detecta', async () => {
    db.query.mockResolvedValueOnce([[HOMENAJE]])
    const res = resDoble()

    await cambiarSala(reqDoble({ sala_id: '5', motivo: 'Traslado' }), res, e => { throw e })

    expect(res.codigo).toBe(400)
  })
})

// ── El homenaje finalizado ─────────────────────────────────────────────────
//
// Decisión: NO se permite moverlo. Un homenaje FINALIZADO tiene la salida
// firmada y el ser querido ya salió de la sede: no hay nada que trasladar, y
// cambiar la sala reescribiría dónde ocurrió una velación que ya pasó, que es
// de donde leen el informe de visitas y el R-22. Si lo que hay es un error de
// registro, el camino es el desbloqueo administrativo de la salida, que ya
// existe y ya audita.
describe('un homenaje finalizado no se mueve', () => {
  test('estado FINALIZADO: 409 y no se escribe nada', async () => {
    db.query.mockResolvedValueOnce([[{ ...HOMENAJE, estado: 'FINALIZADO' }]])
    const res = resDoble()

    await cambiarSala(reqDoble({ sala_id: 11, motivo: 'Corregir la sala' }), res, e => { throw e })

    expect(res.codigo).toBe(409)
    expect(res.cuerpo.mensaje).toMatch(/finalizado/i)
    expect(res.cuerpo.estado).toBe('FINALIZADO')
    expect(buscar(/INSERT INTO homenaje_sala_auditoria/i)).toBeUndefined()
    expect(buscar(/^\s*UPDATE/i)).toBeUndefined()
  })

  // SALIDA_REGISTRADA sí se puede mover: la salida está anotada pero el
  // homenaje no se cerró, y hasta que se finalice el ser querido puede seguir
  // en la sede.
  test.each(['ABIERTO', 'SALIDA_REGISTRADA'])('estado %s sí se puede mover', async (estado) => {
    mockCaminoFeliz({ homenaje: { ...HOMENAJE, estado } })
    const res = resDoble()

    await cambiarSala(reqDoble({ sala_id: 11, motivo: 'Traslado' }), res, e => { throw e })

    expect(res.codigo).toBe(200)
    expect(buscar(/UPDATE homenajes_sala/i)).toBeDefined()
  })
})

// ── El rastro ──────────────────────────────────────────────────────────────
describe('la auditoría del cambio', () => {
  test('queda escrita con el snapshot de la sala anterior', async () => {
    mockCaminoFeliz()

    await cambiarSala(reqDoble({ sala_id: 11, motivo: '  Se inundó la sala 5  ' }),
      resDoble(), e => { throw e })

    const aud = buscar(/INSERT INTO homenaje_sala_auditoria/i)
    expect(aud).toBeDefined()

    const [homenajeId, visitaId, seccion, accion, snapshot, motivo, usuario, nombre] = aud.params
    expect(homenajeId).toBe('42')
    expect(visitaId).toBeNull()
    // El valor nuevo del ENUM de `seccion` que agrega la migración.
    expect(seccion).toBe('CAMBIO_SALA')
    expect(accion).toBe('UPDATE')
    // El motivo se guarda recortado: los espacios de sobra del textarea no son
    // parte de lo que la persona escribió.
    expect(motivo).toBe('Se inundó la sala 5')
    expect(usuario).toBe('TESTER')
    expect(nombre).toBe('Tester')

    // El snapshot tiene la sala de la que salió, con nombre y código: con solo
    // el id habría que adivinar después a qué sala correspondía ese día.
    expect(JSON.parse(snapshot)).toEqual({
      sala_id: 5,
      sala_codigo: 'S5',
      sala_nombre: 'Sala 5',
      sede_id: 1,
      sede_nombre: 'Los Olivos',
      estado: 'ABIERTO',
    })
  })

  // El orden importa: si el rastro falla, el homenaje no se mueve. Al revés
  // quedaría un homenaje movido sin que nadie sepa quién ni por qué, que es
  // exactamente el problema que este endpoint vino a resolver.
  test('se escribe ANTES del UPDATE', async () => {
    mockCaminoFeliz()

    await cambiarSala(reqDoble({ sala_id: 11, motivo: 'Traslado' }), resDoble(), e => { throw e })

    const sqls = consultas().map(q => q.sql)
    const iAud    = sqls.findIndex(s => /INSERT INTO homenaje_sala_auditoria/i.test(s))
    const iUpdate = sqls.findIndex(s => /UPDATE homenajes_sala/i.test(s))
    expect(iAud).toBeGreaterThanOrEqual(0)
    expect(iUpdate).toBeGreaterThan(iAud)
  })

  test('si falla el INSERT de auditoría, el homenaje no se mueve', async () => {
    db.query
      .mockResolvedValueOnce([[HOMENAJE]])
      .mockResolvedValueOnce([[{ id: 11 }]])
      .mockRejectedValueOnce(new Error('ER_TRUNCATED_WRONG_VALUE: seccion'))
    const next = jest.fn()

    await cambiarSala(reqDoble({ sala_id: 11, motivo: 'Traslado' }), resDoble(), next)

    expect(next).toHaveBeenCalled()
    expect(buscar(/UPDATE homenajes_sala/i)).toBeUndefined()
  })
})
