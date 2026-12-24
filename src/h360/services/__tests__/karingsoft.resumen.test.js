// src/h360/services/__tests__/karingsoft.resumen.test.js
// resumenServicios: el resumen de la orden que pide la pantalla de salas de
// Prenecesidad (GenFlow). Se prueba por lo que arma y por lo que ata, con el
// mismo doble de mssql que karingsoft.duelo.test.js: el ERP es de producción y
// de otro sistema, así que nunca se conecta.

const consultas = []
let filas = []
// Igual que el driver real, un parámetro más largo que su VarChar(n) revienta.
const requestDoble = () => {
  const r = { params: {}, tipos: {} }
  r.input = (nombre, tipo, valor) => { r.params[nombre] = valor; r.tipos[nombre] = tipo; return r }
  r.query = sql => {
    for (const [nombre, tipo] of Object.entries(r.tipos)) {
      if (tipo.max !== undefined && String(r.params[nombre]).length > tipo.max)
        throw new Error(`Parameter ("@${nombre}"): Data type 0xA7 has an invalid data length or metadata length.`)
    }
    consultas.push({ sql, params: r.params, tipos: r.tipos })
    return { recordset: filas }
  }
  return r
}

jest.mock('mssql', () => ({
  connect: jest.fn(async () => ({ request: requestDoble })),
  VarChar: max => ({ nombre: 'VarChar', max }), Date: 'Date', NVarChar: () => ({ nombre: 'NVarChar' }),
}))

const ks = require('../karingsoft.service')

beforeEach(() => {
  consultas.length = 0
  filas = []
  process.env.KS_HOST = 'x'; process.env.KS_DATABASE = 'y'; process.env.KS_USER = 'z'
})

const plano = sql => sql.replace(/\s+/g, ' ')
// La consulta tiene WHERE dentro de los OUTER APPLY; el filtro de la orden es el último.
const whereExterior = sql => plano(sql).split(/\bWHERE\b/).pop()
const nombresEnSql = sql => [...new Set(sql.match(/@p_\w+/g) ?? [])].map(p => p.slice(1)).sort()
const nombresAtados = params => Object.keys(params).sort()
const rechazo = async promesa => {
  try { await promesa } catch (e) { return e }
  throw new Error('se esperaba que la promesa se rechazara y se resolvió')
}

// La expresión del lugar del destino final, con los espacios colapsados. La
// licencia de inhumación y el resumen deben usar exactamente esta.
const LUGAR_DESTINO = "CASE WHEN df.servicio_desc LIKE '%Olivos%' THEN 'JARDINES LOS OLIVOS' WHEN df.servicio_desc LIKE '%Esperanza%' THEN 'JARDINES LA ESPERANZA' WHEN df.servicio_desc LIKE '%Pamplona%' THEN 'JARDINES DE PAMPLONA' ELSE ISNULL(df.tercero_nombre, df.servicio_desc) END"

// La expresión del nombre del fallecido, con los espacios colapsados. El resumen
// y la pantalla de duelo (R-56) deben usar exactamente esta.
const NOMBRE_FALLECIDO = "LTRIM(RTRIM( LTRIM(RTRIM(ISNULL(o.primer_apellido_fallecido,''))) + ' ' + LTRIM(RTRIM(ISNULL(o.segundo_apellido_fallecido,''))) + ' ' + LTRIM(RTRIM(ISNULL(o.nombres_fallecido,'')))))"

const FILA = (extra = {}) => ({
  orden_servicio: '42652', tipo_servicio: 'PLAN EXEQUIAL', convenio: 'COOMEVA',
  destino_codigo: 'I', observaciones: 'Llegan a las 3',
  exequia_lugar: 'PARROQUIA SAN JOSE', exequia_fecha: '2026-12-04', exequia_hora_cruda: '230PM',
  destino_lugar: 'JARDINES LOS OLIVOS', ser_querido: 'PEREZ GOMEZ LUIS', ...extra
})

describe('resumenServicios: qué contratos consulta', () => {
  test('sin contratos válidos devuelve {} y no pide la conexión', async () => {
    delete process.env.KS_HOST            // si pidiera la conexión, lanzaría «no está configurada»
    expect(await ks.resumenServicios([])).toEqual({})
    expect(await ks.resumenServicios([null, undefined, '', '   ', 'X'.repeat(21)])).toEqual({})
    expect(await ks.resumenServicios(undefined)).toEqual({})
    expect(consultas).toHaveLength(0)
  })

  test('recorta, descarta vacíos y repetidos y ata un VarChar(20) por contrato', async () => {
    await ks.resumenServicios(['A-1', ' A-2 ', 'A-1', '', 'B'.repeat(20)])
    const { sql, params, tipos } = consultas[0]
    expect(params).toEqual({ p_c0: 'A-1', p_c1: 'A-2', p_c2: 'B'.repeat(20) })
    for (const nombre of Object.keys(params)) expect(tipos[nombre]).toEqual({ nombre: 'VarChar', max: 20 })
    expect(nombresEnSql(sql)).toEqual(nombresAtados(params))
  })

  test('un contrato de más de 20 caracteres se descarta sin tumbar a los demás', async () => {
    await ks.resumenServicios(['X'.repeat(21), 'A-1'])
    expect(consultas[0].params).toEqual({ p_c0: 'A-1' })
  })

  test('filtra la orden de servicio (tipo_documento 50) por la lista de contratos', async () => {
    await ks.resumenServicios(['A-1', 'A-2'])
    const where = whereExterior(consultas[0].sql)
    expect(where).toMatch(/o\.tipo_documento = 50/)
    expect(where).toMatch(/o\.orden_servicio IN \(@p_c0, @p_c1\)/)
    expect(plano(consultas[0].sql)).toMatch(/FROM salas_ordenes_view o/)
  })

  test('hace una sola consulta para todos los contratos', async () => {
    await ks.resumenServicios(['A-1', 'A-2', 'A-3'])
    expect(consultas).toHaveLength(1)
  })

  test('admite hasta TOPE_RESUMEN contratos', async () => {
    expect(ks.TOPE_RESUMEN).toBe(200)
    await ks.resumenServicios(Array.from({ length: 200 }, (_, i) => `C-${i}`))
    expect(Object.keys(consultas[0].params)).toHaveLength(200)
  })

  test('con más de TOPE_RESUMEN contratos lanza un error 400 antes de consultar', async () => {
    const err = await rechazo(ks.resumenServicios(Array.from({ length: 201 }, (_, i) => `C-${i}`)))
    expect(err.status).toBe(400)
    expect(err.message).toMatch(/resumenServicios/)
    expect(consultas).toHaveLength(0)
  })
})

describe('resumenServicios: qué lee del ERP', () => {
  test('solo lee', async () => {
    await ks.resumenServicios(['A-1'])
    expect(consultas[0].sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|MERGE|ALTER)\b/i)
    expect(consultas[0].sql).toMatch(/^\s*SELECT\b/i)
  })

  test('la exequia es el servicio 170 y el destino es categoría 4 sin el 104', async () => {
    await ks.resumenServicios(['A-1'])
    const sql = plano(consultas[0].sql)
    expect(sql).toMatch(/d\.servicio = '170'/)
    expect(sql).toMatch(/s\.servicio_categoria = 4 AND d\.servicio <> '104'/)
    expect(sql).toMatch(/ORDER BY CASE WHEN t\.nombre IS NOT NULL THEN 0 ELSE 1 END, d\.contador\) df/)
  })

  test('la exequia del ERP es la primera por fecha y orden del detalle', async () => {
    await ks.resumenServicios(['A-1'])
    expect(plano(consultas[0].sql)).toMatch(/ORDER BY d\.fecha, d\.contador\) ex\b/)
  })

  // LUGAR_DESTINO_FINAL lee df.servicio_desc y df.tercero_nombre: si el APPLY
  // cambia esos alias, la consulta falla en producción y las pruebas no lo verían.
  test('el destino expone servicio_desc y tercero_nombre, que usa la expresión del lugar', async () => {
    await ks.resumenServicios(['A-1'])
    const sql = plano(consultas[0].sql)
    expect(sql).toMatch(/SELECT TOP 1 s\.descripcion AS servicio_desc, RTRIM\(t\.nombre\) AS tercero_nombre FROM salas_ordenes_detalle d JOIN salas_servicios s/)
  })

  // Una fecha que sale como Date se serializa en UTC y en Bogotá cae el día anterior.
  test('la fecha de la exequia sale como texto YYYY-MM-DD y la hora es lo que va antes del guion', async () => {
    await ks.resumenServicios(['A-1'])
    const sql = plano(consultas[0].sql)
    expect(sql).toMatch(/CONVERT\(varchar\(10\), ex\.fecha, 23\) AS exequia_fecha/)
    expect(sql).toMatch(/CHARINDEX\('-', ex\.observacion\)/)
  })

  test('el lugar del destino usa la misma expresión que la licencia de inhumación', async () => {
    await ks.resumenServicios(['A-1'])
    expect(plano(consultas[0].sql)).toContain(`${LUGAR_DESTINO}) AS destino_lugar`)
    consultas.length = 0
    await ks.licenciaInhumacion('42652')
    expect(plano(consultas[0].sql)).toContain(`UPPER(${LUGAR_DESTINO}) + ' / ' +`)
  })

  // Si la columna fuera text/ntext, SQL Server rechazaría RTRIM y fallaría todo
  // el resumen; se lee cruda, como en CONSULTA_ORDEN, y se recorta en JS.
  test('las observaciones se leen crudas, sin funciones de texto en SQL', async () => {
    await ks.resumenServicios(['A-1'])
    expect(plano(consultas[0].sql)).toMatch(/\bo\.observaciones AS observaciones\b/)
    expect(consultas[0].sql).not.toMatch(/\(\s*o\.observaciones|ISNULL\(o\.observaciones/)
  })
})

describe('resumenServicios: cómo entrega cada orden', () => {
  test('las observaciones con espacios alrededor salen recortadas', async () => {
    filas = [FILA({ observaciones: '  Llegan a las 3  \n' })]
    const r = await ks.resumenServicios(['42652'])
    expect(r['42652'].observaciones).toBe('Llegan a las 3')
  })

  test('arma el resumen por contrato, sin espacios en la clave', async () => {
    filas = [FILA({ orden_servicio: '42652  ' })]
    expect(await ks.resumenServicios(['42652'])).toEqual({
      '42652': {
        tipo_servicio: 'PLAN EXEQUIAL',
        convenio: 'COOMEVA',
        destino_final: { tipo: 'Inhumación', lugar: 'JARDINES LOS OLIVOS' },
        observaciones: 'Llegan a las 3',
        exequia: { fecha: '2026-12-04', hora: '2:30 PM', lugar: 'PARROQUIA SAN JOSE' },
        ser_querido: 'PEREZ GOMEZ LUIS',
      },
    })
  })

  test.each([
    ['I', 'Inhumación'], ['C', 'Cremación'], ['T', 'Traslado'], [' C ', 'Cremación'], ['X', 'X'],
  ])('el código de destino %p se muestra como %p', async (codigo, tipo) => {
    filas = [FILA({ destino_codigo: codigo })]
    const r = await ks.resumenServicios(['42652'])
    expect(r['42652'].destino_final.tipo).toBe(tipo)
  })

  test('el destino sin tipo ni lugar es null, y con una sola parte la conserva', async () => {
    filas = [FILA({ orden_servicio: 'A', destino_codigo: '  ', destino_lugar: null }),
             FILA({ orden_servicio: 'B', destino_codigo: null, destino_lugar: 'JARDINES DE PAMPLONA' }),
             FILA({ orden_servicio: 'C', destino_codigo: 'C', destino_lugar: '' })]
    const r = await ks.resumenServicios(['A', 'B', 'C'])
    expect(r.A.destino_final).toBeNull()
    expect(r.B.destino_final).toEqual({ tipo: null, lugar: 'JARDINES DE PAMPLONA' })
    expect(r.C.destino_final).toEqual({ tipo: 'Cremación', lugar: null })
  })

  test('sin servicio 170 la exequia es null', async () => {
    filas = [FILA({ exequia_lugar: null, exequia_fecha: null, exequia_hora_cruda: null })]
    const r = await ks.resumenServicios(['42652'])
    expect(r['42652'].exequia).toBeNull()
  })

  test('una exequia sin hora entrega hora vacía', async () => {
    filas = [FILA({ exequia_hora_cruda: '' })]
    const r = await ks.resumenServicios(['42652'])
    expect(r['42652'].exequia).toEqual({ fecha: '2026-12-04', hora: '', lugar: 'PARROQUIA SAN JOSE' })
  })

  test('los textos vacíos o con solo espacios salen como null', async () => {
    filas = [FILA({ tipo_servicio: '   ', convenio: '', observaciones: '' })]
    const r = await ks.resumenServicios(['42652'])
    expect(r['42652'].tipo_servicio).toBeNull()
    expect(r['42652'].convenio).toBeNull()
    expect(r['42652'].observaciones).toBeNull()
  })

  test('si el ERP devuelve dos filas del mismo contrato, vale la primera', async () => {
    filas = [FILA({ convenio: 'PRIMERO' }), FILA({ convenio: 'SEGUNDO' })]
    const r = await ks.resumenServicios(['42652'])
    expect(r['42652'].convenio).toBe('PRIMERO')
  })

  test('un contrato que el ERP no conoce no aparece', async () => {
    filas = [FILA()]
    const r = await ks.resumenServicios(['42652', '99999'])
    expect(Object.keys(r)).toEqual(['42652'])
  })
})

describe('resumenServicios: contratante y solicitante de la orden (spec 2026-12-24)', () => {
  test('sin la opción, la consulta no lee ni el titular ni el bloque SOLICITANTE', async () => {
    filas = [FILA()]
    const r = await ks.resumenServicios(['42652'])
    expect(consultas[0].sql).not.toMatch(/cotizante|id_titular|salas_ordenes so\b|\bpe\./)
    expect(r['42652']).not.toHaveProperty('contratante')
    expect(r['42652']).not.toHaveProperty('solicitante')
  })

  test('con la opción, el contratante es el titular: el tercero de salas_ordenes.id_titular', async () => {
    await ks.resumenServicios(['42652'], { conPersonas: true })
    const sql = plano(consultas[0].sql)
    expect(sql).toMatch(/OUTER APPLY \(SELECT TOP 1 .* FROM salas_ordenes so LEFT JOIN terceros ti ON ti\.compania = so\.compania AND ti\.tercero = so\.id_titular WHERE so\.orden_servicio = o\.orden_servicio\) pe/)
    expect(sql).toContain('RTRIM(ti.nombre) AS contratante,')
    expect(sql).toContain('ti.telefonos AS contratante_telefono,')
  })

  test('con la opción, el solicitante es el bloque SOLICITANTE (*_cotizante) con las expresiones del R-34', async () => {
    await ks.resumenServicios(['42652'], { conPersonas: true })
    const sql = plano(consultas[0].sql)
    expect(sql).toMatch(/ISNULL\(so\.nombres_cotizante, ''\).*ISNULL\(so\.primer_apellido_cotizante, ''\).*ISNULL\(so\.segundo_apellido_cotizante, ''\)\)\)\)\) AS solicitante,/)
    expect(sql).toContain("COALESCE(NULLIF(RTRIM(so.telefonos_cotizante), ''), NULLIF(RTRIM(so.telefono_servicio), ''), NULLIF(RTRIM(so.telefonos_reclama), ''), ''))) AS solicitante_telefono")
    expect(sql).toMatch(/AS destino_lugar, pe\.contratante, pe\.contratante_telefono, pe\.solicitante, pe\.solicitante_telefono FROM salas_ordenes_view o/)
  })

  test('con la opción el filtro de la orden sigue siendo el último WHERE, y solo lee', async () => {
    await ks.resumenServicios(['A-1', 'A-2'], { conPersonas: true })
    const where = whereExterior(consultas[0].sql)
    expect(where).toMatch(/o\.tipo_documento = 50/)
    expect(where).toMatch(/o\.orden_servicio IN \(@p_c0, @p_c1\)/)
    expect(consultas[0].sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|MERGE|ALTER)\b/i)
    expect(nombresEnSql(consultas[0].sql)).toEqual(nombresAtados(consultas[0].params))
  })

  test('entrega el contratante y el solicitante recortados y con los espacios colapsados', async () => {
    filas = [FILA({
      contratante: 'GOMEZ  RUIZ MARTA ', contratante_telefono: ' 3001234567 ',
      solicitante: ' ANA  PEREZ ', solicitante_telefono: ' 3112223344  3005556677 '
    })]
    const r = await ks.resumenServicios(['42652'], { conPersonas: true })
    expect(r['42652'].contratante).toEqual({ nombre: 'GOMEZ RUIZ MARTA', telefono: '3001234567' })
    expect(r['42652'].solicitante).toEqual({ nombre: 'ANA PEREZ', telefono: '3112223344  3005556677' })
    expect(r['42652'].convenio).toBe('COOMEVA')
  })

  test('sin nombre ni teléfono cada persona es null; con uno solo conserva ese', async () => {
    filas = [
      FILA({ orden_servicio: 'A', contratante: null, contratante_telefono: null, solicitante: '  ', solicitante_telefono: '' }),
      FILA({ orden_servicio: 'B', contratante: null, contratante_telefono: '3001234567', solicitante: 'ANA PEREZ', solicitante_telefono: null })
    ]
    const r = await ks.resumenServicios(['A', 'B'], { conPersonas: true })
    expect(r.A.contratante).toBeNull()
    expect(r.A.solicitante).toBeNull()
    expect(r.B.contratante).toEqual({ nombre: null, telefono: '3001234567' })
    expect(r.B.solicitante).toEqual({ nombre: 'ANA PEREZ', telefono: null })
  })
})

describe('resumenServicios: ser querido (spec 2026-12-09)', () => {
  test('lee el nombre del fallecido con la misma expresión de la pantalla de duelo', async () => {
    await ks.resumenServicios(['A-1'])
    expect(plano(consultas[0].sql)).toContain(`${NOMBRE_FALLECIDO} AS ser_querido`)
    consultas.length = 0
    await ks.resumenServicios(['A-1'], { conPersonas: true })
    expect(plano(consultas[0].sql)).toContain(`${NOMBRE_FALLECIDO} AS ser_querido`)
    consultas.length = 0
    await ks.ordenesDelRango('2026-11-04', '2026-11-05')
    expect(plano(consultas[0].sql)).toContain(`${NOMBRE_FALLECIDO} AS nombre_ser_querido`)
  })

  test('entrega el ser querido con los espacios colapsados', async () => {
    filas = [FILA({ ser_querido: ' PEREZ  LUIS CARLOS ' })]
    const r = await ks.resumenServicios(['42652'])
    expect(r['42652'].ser_querido).toBe('PEREZ LUIS CARLOS')
  })

  test.each([[null], [''], ['   ']])('con %p el ser querido es null', async (valor) => {
    filas = [FILA({ ser_querido: valor })]
    const r = await ks.resumenServicios(['42652'])
    expect(r['42652'].ser_querido).toBeNull()
  })
})
