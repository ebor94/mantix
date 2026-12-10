// Qué fotos tiene un registro del laboratorio:
// GET /laboratorio/registros/:id/evidencias.
//
// Es el eslabón del medio. `GET /laboratorio/evidencia/:id` ya servía UNA foto
// por id de FILA de evidencia, y el historial ya mostraba el CONTEO; lo que no
// existía era la forma de saber qué ids pedir. Lo que se cuida acá, en orden de
// qué duele más si se rompe:
//
//  1. Que `ruta` NO VIAJE. Es la ruta en disco con la que se abre el archivo:
//     al frontend no le sirve —la foto se pide por id— y publicarla filtra la
//     estructura del servidor. Se afirma dos veces, porque hay dos trancas: la
//     lista de columnas del SELECT y el armado campo por campo de la respuesta.
//  2. Que 404 y `[]` sean cosas distintas. Un registro inexistente es 404; uno
//     que existe sin fotos es `[]`. Si las dos respondieran `[]`, un id
//     equivocado se vería en pantalla como «este registro no tiene fotos», que
//     es lo contrario de lo que pasó. Una prueba que solo mire `[]` las deja
//     pasar a las dos.
//  3. Que `created_at` se formatee en SQL. El pool no fija `dateStrings`: un
//     TIMESTAMP crudo vuelve como objeto, Express lo serializa en UTC y en
//     Colombia (UTC-5) la hora de la foto se vería cinco horas antes.
//  4. Que la consulta vaya a `h360_lab_evidencia` y no a la de vehículos. Los
//     dos autoincrementos arrancan en 1, así que el choque de ids es lo normal
//     y no la excepción: con la tabla equivocada el laboratorio mostraría como
//     propias las fotos de una carroza.
//  5. Que `en_drive` sea un booleano y no el `drive_file_id`.

jest.mock('../../config/db', () => ({ query: jest.fn(), getConnection: jest.fn() }))

// Los dos servicios que el controlador carga al requerirse. Se doblan para no
// arrastrar sharp, multer ni la generación del día: nada de eso participa en
// esta lectura. `servirEvidenciaDesde` es una fábrica que el controlador llama
// al cargarse, así que el doble tiene que devolver una función.
jest.mock('../../services/laboratorio.service', () => ({
  generarDia: jest.fn(),
  cerrarDiariasVencidas: jest.fn(),
  ejecutarGeneracionDiaria: jest.fn(),
}))
jest.mock('../../services/desinfeccionEvidencia.service', () => ({
  guardarEvidencias: jest.fn(),
  descartarEvidencias: jest.fn(),
  enviarEvidenciasADrive: jest.fn(),
  servirEvidenciaDesde: jest.fn(tabla => Object.assign(jest.fn(), { tabla })),
}))

const db   = require('../../config/db')
const ctrl = require('../laboratorio.controller')

// ── Dobles de Express ──────────────────────────────────────────────────────
function resFalso() {
  const res = {
    codigo: 200,
    cuerpo: undefined,
    status(c) { this.codigo = c; return this },
    json(b)   { this.cuerpo = b; return this },
  }
  return res
}

const SUPERVISORA = { usuario: 'SUP1', nombre: 'Supervisora', rol: 'supervisora' }

const reqFalso = ({ params = {}, user = SUPERVISORA } = {}) => ({ body: {}, query: {}, params, user })

async function llamar(fn, req) {
  const res = resFalso()
  const next = jest.fn()
  await fn(req, res, next)
  return { res, next }
}

// ── Las filas, como las devuelve MySQL ─────────────────────────────────────
//
// `created_at` ya formateado por DATE_FORMAT y `en_drive` como 1/0: MySQL no
// tiene booleano y `(x IS NOT NULL)` vuelve como entero. Y `ruta` incluida A
// PROPÓSITO, aunque el SELECT no la pida: así la prueba de que no viaja mide el
// armado de la respuesta y no solo el texto de la consulta.
const FOTO_EN_DRIVE = {
  id: 12, nombre_original: 'IMG_0041.jpg', mime: 'image/jpeg', bytes: 184320,
  created_at: '2026-12-09 14:22', en_drive: 1,
  ruta: '2026/12/lab-barrer-55-1765289000-1-a1b2c3.jpg',
}
const FOTO_SIN_DRIVE = {
  id: 13, nombre_original: 'IMG_0042.jpg', mime: 'image/jpeg', bytes: 120044,
  created_at: '2026-12-09 14:25', en_drive: 0,
  ruta: '2026/12/lab-barrer-55-1765289100-2-d4e5f6.jpg',
}

/**
 * Las dos consultas se discriminan por un alias PROPIO de cada una:
 * `registro_existe` la comprobación y `en_drive` la lista.
 *
 * Nunca por `/COUNT\(\*\)/`: `SELECT_REGISTRO` de este mismo controlador lleva
 * un `COUNT(*)` de evidencias, y un patrón genérico le devolvería a una
 * consulta la cifra de la otra sin que nada falle.
 */
function prepararPool({ registroExiste = true, filas = [FOTO_EN_DRIVE, FOTO_SIN_DRIVE] } = {}) {
  db.query.mockImplementation(async sql => {
    if (/AS registro_existe/i.test(sql)) return [registroExiste ? [{ registro_existe: 1 }] : []]
    if (/AS en_drive/i.test(sql))        return [filas]
    return [[]]
  })
}

const sqlDeLaLista = () =>
  (db.query.mock.calls.find(([sql]) => /AS en_drive/i.test(sql)) || [''])[0]

beforeEach(() => {
  jest.clearAllMocks()
  prepararPool()
})

// ═══════════════════════════════════════════════════════════════════════════
describe('la función que monta la ruta existe', () => {
  // Si no la exporta, `router.get` recibe undefined y la suite de rutas no
  // arranca con un error que no señala a ninguna línea de este módulo.
  test('exporta listarEvidencias', () => {
    expect(typeof ctrl.listarEvidencias).toBe('function')
  })
})

// ═══════════════════════════════════════════════════════════════════════════
describe('lista las fotos del registro', () => {
  test('devuelve un arreglo pelado, en orden, con lo que el visor necesita', async () => {
    const { res, next } = await llamar(ctrl.listarEvidencias, reqFalso({ params: { id: '55' } }))

    expect(next).not.toHaveBeenCalled()
    expect(res.codigo).toBe(200)
    expect(res.cuerpo).toEqual([
      {
        id: 12, nombre_original: 'IMG_0041.jpg', mime: 'image/jpeg', bytes: 184320,
        created_at: '2026-12-09 14:22', en_drive: true,
      },
      {
        id: 13, nombre_original: 'IMG_0042.jpg', mime: 'image/jpeg', bytes: 120044,
        created_at: '2026-12-09 14:25', en_drive: false,
      },
    ])
  })

  test('consulta por el registro que se pidió y ordena por id', async () => {
    await llamar(ctrl.listarEvidencias, reqFalso({ params: { id: '55' } }))

    const llamada = db.query.mock.calls.find(([sql]) => /AS en_drive/i.test(sql))
    expect(llamada[1]).toEqual([55])
    expect(llamada[0]).toMatch(/WHERE registro_id = \?/)
    expect(llamada[0]).toMatch(/ORDER BY id/)
  })

  // Los dos autoincrementos arrancan en 1: con la tabla equivocada el
  // laboratorio mostraría como propias las fotos de una carroza.
  test('lee la tabla del laboratorio y no la de vehículos', async () => {
    await llamar(ctrl.listarEvidencias, reqFalso({ params: { id: '55' } }))

    expect(sqlDeLaLista()).toMatch(/FROM h360_lab_evidencia/)
    expect(sqlDeLaLista()).not.toMatch(/h360_desinf_evidencia/)
  })
})

// ═══════════════════════════════════════════════════════════════════════════
describe('`ruta` nunca viaja', () => {
  // Tranca 1: el SELECT enumera las columnas y `ruta` no está. Un `SELECT *`
  // la devolvería el día que alguien agregue una columna sin mirar acá.
  test('la consulta no pide `ruta` ni usa `SELECT *`', async () => {
    await llamar(ctrl.listarEvidencias, reqFalso({ params: { id: '55' } }))

    expect(sqlDeLaLista()).not.toMatch(/\bruta\b/)
    expect(sqlDeLaLista()).not.toMatch(/SELECT\s+\*/i)
  })

  // Tranca 2: la respuesta se arma campo por campo. Las filas del doble TRAEN
  // `ruta` justamente para que esta prueba falle si alguien reenvía la fila.
  test('la respuesta no la trae aunque la fila de la base la traiga', async () => {
    const { res } = await llamar(ctrl.listarEvidencias, reqFalso({ params: { id: '55' } }))

    for (const foto of res.cuerpo) {
      expect(foto).not.toHaveProperty('ruta')
      expect(Object.keys(foto).sort()).toEqual(
        ['bytes', 'created_at', 'en_drive', 'id', 'mime', 'nombre_original'])
    }
    expect(JSON.stringify(res.cuerpo)).not.toContain('a1b2c3')
  })

  // El id del archivo en Drive es un dato de la integración: la pantalla solo
  // necesita saber si la copia existe.
  test('`en_drive` es booleano y el drive_file_id no sale', async () => {
    prepararPool({
      filas: [{ ...FOTO_EN_DRIVE, drive_file_id: '1aBcDeFgHiJkLmNoPqRsTuVwXyZ012345' }],
    })
    const { res } = await llamar(ctrl.listarEvidencias, reqFalso({ params: { id: '55' } }))

    expect(res.cuerpo[0].en_drive).toBe(true)
    expect(res.cuerpo[0]).not.toHaveProperty('drive_file_id')
  })

  test('`en_drive` se calcula en SQL como IS NOT NULL, no con el id', async () => {
    await llamar(ctrl.listarEvidencias, reqFalso({ params: { id: '55' } }))

    expect(sqlDeLaLista()).toMatch(/\(drive_file_id IS NOT NULL\) AS en_drive/)
  })
})

// ═══════════════════════════════════════════════════════════════════════════
describe('`created_at` sale como texto, formateado en SQL', () => {
  // El pool no fija `dateStrings` y acá no se toca: un TIMESTAMP crudo vuelve
  // como objeto Date y Express lo serializa en UTC.
  test('la consulta lo formatea con DATE_FORMAT a AAAA-MM-DD HH:MM', async () => {
    await llamar(ctrl.listarEvidencias, reqFalso({ params: { id: '55' } }))

    expect(sqlDeLaLista()).toMatch(
      /DATE_FORMAT\(created_at, *'%Y-%m-%d %H:%i'\) AS created_at/)
  })

  test('lo que sale es el texto de la base, sin recortar ningún ISO en JS', async () => {
    const { res } = await llamar(ctrl.listarEvidencias, reqFalso({ params: { id: '55' } }))

    expect(res.cuerpo[0].created_at).toBe('2026-12-09 14:22')
    expect(typeof res.cuerpo[0].created_at).toBe('string')
  })
})

// ═══════════════════════════════════════════════════════════════════════════
describe('registro que no existe contra registro sin fotos', () => {
  // Son dos cosas distintas y la pantalla las muestra distinto. Una
  // implementación que devuelva `[]` en los dos casos pasa una prueba floja y
  // miente en pantalla.
  test('un registro que no existe es 404', async () => {
    prepararPool({ registroExiste: false })
    const { res, next } = await llamar(ctrl.listarEvidencias, reqFalso({ params: { id: '9999' } }))

    expect(res.codigo).toBe(404)
    expect(res.cuerpo.mensaje).toMatch(/no existe/i)
    // Y no es un `[]` disfrazado.
    expect(Array.isArray(res.cuerpo)).toBe(false)
    // El TypeError que se iría por `next(err)` como un 500 sin causa: la
    // comprobación lee `fila?.campo` sobre un `[[]]` y no desestructura.
    expect(next).not.toHaveBeenCalled()
  })

  test('con el registro inexistente no se consulta la tabla de evidencia', async () => {
    prepararPool({ registroExiste: false })
    await llamar(ctrl.listarEvidencias, reqFalso({ params: { id: '9999' } }))

    expect(db.query.mock.calls.some(([sql]) => /AS en_drive/i.test(sql))).toBe(false)
  })

  test('un registro que existe y no tiene fotos es 200 con un arreglo vacío', async () => {
    prepararPool({ filas: [] })
    const { res, next } = await llamar(ctrl.listarEvidencias, reqFalso({ params: { id: '55' } }))

    expect(res.codigo).toBe(200)
    expect(res.cuerpo).toEqual([])
    expect(next).not.toHaveBeenCalled()
  })

  test('la existencia se comprueba contra la tabla de registros del laboratorio', async () => {
    await llamar(ctrl.listarEvidencias, reqFalso({ params: { id: '55' } }))

    const [sql, params] = db.query.mock.calls.find(([s]) => /AS registro_existe/i.test(s))
    expect(sql).toMatch(/FROM h360_lab_registro WHERE id = \?/)
    expect(params).toEqual([55])
  })
})

// ═══════════════════════════════════════════════════════════════════════════
describe('un id que no es un id', () => {
  test.each(['abc', '0', '-3', '2.5', '', undefined])(
    'el id %p se rechaza con 400 y sin tocar la base', async (id) => {
      const { res } = await llamar(ctrl.listarEvidencias, reqFalso({ params: { id } }))

      expect(res.codigo).toBe(400)
      expect(db.query).not.toHaveBeenCalled()
    })
})
