// src/h360/services/__tests__/karingsoft.parque.test.js
// ordenParque: la orden de parque que el asesor anota en el cliente de GenFlow
// (spec 2026-12-16). Se prueba por lo que arma y por lo que ata, con un doble
// de mssql que devuelve varios recordsets: el ERP es de producción y de otro
// sistema, así que nunca se conecta.

const consultas = []
let conjuntos = []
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
    return { recordsets: conjuntos, recordset: conjuntos[0] ?? [] }
  }
  return r
}

jest.mock('mssql', () => ({
  connect: jest.fn(async () => ({ request: requestDoble })),
  VarChar: max => ({ nombre: 'VarChar', max }), Date: 'Date', NVarChar: () => ({ nombre: 'NVarChar' }),
}))

const ks = require('../karingsoft.service')

const plano = sql => sql.replace(/\s+/g, ' ')

const CABECERA = {
  fecha: '2026-12-14', sede: ' PARQUE CEMENTERIO ', tipo_servicio: 'INHUMACION CUERPO', entidad: 'PARTICULAR',
  convenio: '  ', titular_nombre: 'MARTA GOMEZ RUIZ   ', titular_telefono: '3001234567 ', parentesco: 'PADRE',
  ser_querido: 'JUAN GOMEZ PEREZ', fecha_fallecimiento: '2026-12-12', destino_final: 'INHUMACION CUERPO',
  inhumacion: 'I', ubicacion: 'B-12', contrato: 'C-77', propietario: 'MARTA GOMEZ RUIZ', vendedor: 'ANA TORRES ',
}
const LOTE = {
  vinculo: 'orden', ubicacion: 'B-12', acomodacion: 'PRIMER NIVEL', fecha: '2026-12-15', servicio: 'INHUMACION',
  inicia: '2026-12-15', termina: '2030-12-15', nombres_propietario: 'MARTA GOMEZ RUIZ', numero_contrato: ' ', contrato: 'C-77',
}
const EXHUMACION = { vinculo: 'orden', fecha: '2031-01-15', procedimiento: 'TRASLADO A OSARIO', observaciones: ' Con la familia ' }
const CREMACION = { fecha: '2026-12-16', destino_cenizas: 'OSARIO 4', nombres_reclama_cenizas: 'LUIS GOMEZ', fecha_reclama_cenizas: '2026-12-18' }
const RESPONSABLE = { nombres_responsable: 'LUIS GOMEZ ', telefonos_responsable: '3109876543', parentesco: 'HIJO', email: '' }

beforeEach(() => {
  consultas.length = 0
  conjuntos = []
  process.env.KS_HOST = 'x'; process.env.KS_DATABASE = 'y'; process.env.KS_USER = 'z'
})

describe('ordenParque', () => {
  test('el número va como parámetro VarChar(20), recortado y con el cero, nunca pegado al SQL', async () => {
    await ks.ordenParque(' 024132 ')
    expect(consultas).toHaveLength(1)
    expect(consultas[0].params).toEqual({ p_orden: '024132' })
    expect(consultas[0].tipos.p_orden).toEqual({ nombre: 'VarChar', max: 20 })
    expect(consultas[0].sql).not.toMatch(/024132/)
    expect([...new Set(consultas[0].sql.match(/@p_\w+/g))]).toEqual(['@p_orden'])
  })

  test('solo lee: cinco SELECT en una sola petición', async () => {
    await ks.ordenParque('024132')
    const sql = consultas[0].sql
    expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|MERGE|ALTER|DROP|EXEC)\b/i)
    const sentencias = sql.split(';').map(s => s.trim()).filter(Boolean)
    expect(sentencias).toHaveLength(5)
    for (const s of sentencias) expect(s).toMatch(/^SELECT\b/i)
  })

  test('el encabezado es la orden de parque (tipo = 1) y cada lista trae como máximo 20 filas', async () => {
    await ks.ordenParque('024132')
    const sql = plano(consultas[0].sql)
    expect(sql).toContain('WHERE o.orden_servicio = @p_orden AND o.tipo = 1 ORDER BY o.fecha')
    expect(sql.match(/SELECT TOP 1 /g)).toHaveLength(1)
    expect(sql.match(/SELECT TOP 20 /g)).toHaveLength(4)
    expect(ks.TOPE_PARQUE).toBe(20)
  })

  test('el lote se busca por la orden y, por cédula, con IN sobre la orden de parque', async () => {
    await ks.ordenParque('024132')
    const sql = plano(consultas[0].sql)
    expect(sql).toContain('WHERE l.orden_servicio = @p_orden OR l.orden_servicio_parque = @p_orden OR l.id_fallecido IN (SELECT o.id_fallecido FROM salas_ordenes o WHERE o.orden_servicio = @p_orden AND o.tipo = 1 AND o.id_fallecido > 0)')
    expect(sql).toContain("CASE WHEN l.orden_servicio = @p_orden OR l.orden_servicio_parque = @p_orden THEN 'orden' ELSE 'cedula' END AS vinculo")
  })

  test('exhumaciones, cremación y responsables con los WHERE de la consulta del usuario', async () => {
    await ks.ordenParque('024132')
    const sql = plano(consultas[0].sql)
    expect(sql).toContain('e.procedicmiento_seguir AS procedimiento')
    expect(sql).toContain('WHERE e.orden_servicio_parque = @p_orden OR e.activo_uso IN (SELECT l.activo_uso FROM lotes_usos l WHERE l.orden_servicio = @p_orden OR l.orden_servicio_parque = @p_orden OR l.id_fallecido IN (SELECT o.id_fallecido FROM salas_ordenes o WHERE o.orden_servicio = @p_orden AND o.tipo = 1 AND o.id_fallecido > 0)) ORDER BY e.fecha')
    expect(sql).toContain("CASE WHEN e.orden_servicio_parque = @p_orden OR e.activo_uso IN (SELECT l.activo_uso FROM lotes_usos l WHERE l.orden_servicio = @p_orden OR l.orden_servicio_parque = @p_orden) THEN 'orden' ELSE 'cedula' END AS vinculo")
    expect(sql).toContain('WHERE c.orden_servicio = @p_orden OR c.orden_servicio_parque = @p_orden')
    expect(sql).toContain('FROM salas_ordenes_responsables r WHERE r.orden_servicio = @p_orden ORDER BY r.nombres_responsable')
  })

  test('las fechas salen como texto desde SQL', async () => {
    await ks.ordenParque('024132')
    const sql = plano(consultas[0].sql)
    for (const col of ['o.fecha', 'o.fecha_fallecimiento', 'l.fecha', 'l.inicia', 'l.termina', 'e.fecha', 'c.fecha', 'c.fecha_reclama_cenizas'])
      expect(sql).toContain(`CONVERT(varchar(10), ${col}, 23)`)
  })

  test('no lee los datos delicados, ni los servicios, ni las operaciones', async () => {
    await ks.ordenParque('024132')
    expect(consultas[0].sql).not.toMatch(/causa_deceso|certificado_defuncion|padre_fallecido|madre_fallecido|estado_civil|escolaridad|profesion|ocupacion_fallecido|salas_ordenes_detalle|salas_ordenes_operaciones/i)
  })

  test('arma las cinco partes con los textos recortados y los vacíos en null', async () => {
    conjuntos = [[CABECERA], [LOTE], [EXHUMACION], [CREMACION], [RESPONSABLE]]
    await expect(ks.ordenParque('024132')).resolves.toEqual({
      encontrada: true,
      orden: {
        fecha: '2026-12-14', sede: 'PARQUE CEMENTERIO', tipo_servicio: 'INHUMACION CUERPO', entidad: 'PARTICULAR', convenio: null,
        titular: { nombre: 'MARTA GOMEZ RUIZ', telefono: '3001234567' },
        ser_querido: { nombre: 'JUAN GOMEZ PEREZ', parentesco: 'PADRE', fecha_fallecimiento: '2026-12-12' },
        destino_final: 'INHUMACION CUERPO', ubicacion: 'B-12', contrato: 'C-77', propietario: 'MARTA GOMEZ RUIZ', vendedor: 'ANA TORRES',
      },
      lotes: [{
        vinculo: 'orden', ubicacion: 'B-12', acomodacion: 'PRIMER NIVEL', fecha: '2026-12-15', servicio: 'INHUMACION',
        inicia: '2026-12-15', termina: '2030-12-15', propietario: 'MARTA GOMEZ RUIZ', contrato: 'C-77',
      }],
      exhumaciones: [{ vinculo: 'orden', fecha: '2031-01-15', procedimiento: 'TRASLADO A OSARIO', observaciones: 'Con la familia' }],
      cremaciones: [{ fecha: '2026-12-16', destino_cenizas: 'OSARIO 4', nombres_reclama_cenizas: 'LUIS GOMEZ', fecha_reclama_cenizas: '2026-12-18' }],
      responsables: [{ nombre: 'LUIS GOMEZ', telefono: '3109876543', parentesco: 'HIJO', email: null }],
    })
  })

  test('el contrato del lote es numero_contrato y, si no hay, contrato; el vínculo puede ser por cédula', async () => {
    conjuntos = [[CABECERA], [{ ...LOTE, numero_contrato: 'N-1' }, { ...LOTE, vinculo: 'cedula', numero_contrato: null }], [], [], []]
    const r = await ks.ordenParque('024132')
    expect(r.lotes.map(l => [l.vinculo, l.contrato])).toEqual([['orden', 'N-1'], ['cedula', 'C-77']])
  })

  test('la exhumación de un lote por cédula sale con vínculo cedula; cualquier otro valor es orden', async () => {
    conjuntos = [[CABECERA], [], [EXHUMACION, { ...EXHUMACION, vinculo: 'cedula' }, { ...EXHUMACION, vinculo: null }], [], []]
    const r = await ks.ordenParque('024132')
    expect(r.exhumaciones.map(e => e.vinculo)).toEqual(['orden', 'cedula', 'orden'])
  })

  test('sin descripción del destino final se usa el código de inhumación traducido', async () => {
    conjuntos = [[{ ...CABECERA, destino_final: null, inhumacion: 'C' }], [], [], [], []]
    expect((await ks.ordenParque('024132')).orden.destino_final).toBe('Cremación')
    conjuntos = [[{ ...CABECERA, destino_final: ' ', inhumacion: null }], [], [], [], []]
    expect((await ks.ordenParque('024132')).orden.destino_final).toBeNull()
  })

  test('sin datos del titular ni del ser querido quedan en null', async () => {
    conjuntos = [[{ ...CABECERA, titular_nombre: null, titular_telefono: ' ', ser_querido: '', parentesco: null, fecha_fallecimiento: null }], [], [], [], []]
    const r = await ks.ordenParque('024132')
    expect(r.orden.titular).toBeNull()
    expect(r.orden.ser_querido).toBeNull()
  })

  test('sin encabezado la orden no está, aunque haya otras filas', async () => {
    conjuntos = [[], [LOTE], [], [], [RESPONSABLE]]
    await expect(ks.ordenParque('024132')).resolves.toEqual({ encontrada: false })
  })

  test.each([[null], [undefined], [''], ['   '], ['024 132'], ['X'.repeat(21)]])('el número %p no sirve: no la encuentra y no pide la conexión', async (numero) => {
    delete process.env.KS_HOST   // si pidiera la conexión, obtenerPool lanzaría
    await expect(ks.ordenParque(numero)).resolves.toEqual({ encontrada: false })
    expect(consultas).toHaveLength(0)
  })
})
