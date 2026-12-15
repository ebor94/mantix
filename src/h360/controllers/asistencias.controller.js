const db    = require('../config/db')
const glpi  = require('../services/glpi.service')
const gchat = require('../services/googleChat.service')
const { PERMISOS_ABIERTOS } = require('../middleware/auth')
const { buscarUsuarioPorSam } = require('../services/ldap.service')
const { notificarAsignacion, enviarOrdenPorCierreF02 } = require('../services/asignacionExterna.service')

// El certificado de defunción se estaba llenando con "0" o "PTE" mientras no
// se tenía el número real, y eso lo daba por resuelto. Los reales son
// numéricos y largos (14 dígitos en los registros actuales).
const MIN_DIGITOS_CERTIFICADO = 7
const RE_CERTIFICADO = new RegExp(`^\\d{${MIN_DIGITOS_CERTIFICADO},}$`)
const certificadoValido = v => RE_CERTIFICADO.test(String(v ?? '').trim())

// Los nombres se registran en mayúsculas —así están en los listados, actas y
// avisos—, pero entraban como los escribiera cada asesor. Se normaliza en el
// servidor para que la regla no dependa de la pantalla desde la que se guarde.
const normalizarNombre = v => String(v ?? '').trim().toUpperCase()

/**
 * El documento del Ser Querido se guarda crudo, tal como lo escribió el asesor:
 * «31.856.441», «31856441 » y «31856441» son el mismo documento y así entraron.
 *
 * Esto normaliza solo para comparar —mayúsculas y sin separadores—. Lo guardado
 * no se toca: reescribir las filas históricas no arregla nada y sí cambiaría lo
 * que se ve en actas y listados de casos ya cerrados.
 */
const normalizarDocumento = v => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')

/**
 * Estados en los que un caso ya no «ocupa» el documento del Ser Querido.
 *
 * Son las dos salidas de un caso que no se va a prestar, y la que ya usan en la
 * práctica: el duplicado se creó por error, se desiste el viejo y se vuelve a
 * crear. CERRADO no está en la lista a propósito —un Ser Querido muere una sola
 * vez, así que un segundo caso sobre un documento ya cerrado es un duplicado—.
 */
const ESTADOS_QUE_LIBERAN_DOCUMENTO = ['DESISTIDO', 'RECHAZADO']

// Tipo de traslado: define la tarifa y a quién se le avisa la orden de
// servicio. Local y medicina legal tienen precio fijo; el intermunicipal se
// acuerda con el proveedor.
const TIPOS_TRASLADO = ['MEDICINA_LEGAL', 'LOCAL', 'INTERMUNICIPAL']

// Contrato: conviven dos formatos, cinco dígitos (42226) y prefijado
// (SCR-3937), así que no sirve exigir solo números. Longitud mínima y al menos
// un dígito deja fuera los rellenos tipo "0", "PTE" o "N/A".
const { MIN_LARGO_CONTRATO, contratoValido } = require('../utils/contrato')
const karingsoft = require('../services/karingsoft.service')

// Rol → estados en que puede trabajar
const ESTADOS_POR_ROL = {
  asistente:            ['ASISTENCIA'],
  tanatologo:           ['PRESERVACION'],
  asistente_tanatologo: ['ASISTENCIA', 'PRESERVACION', 'ENCOFRADO', 'ENCUENTRO'],
  supervisora:          ['ENCOFRADO', 'ENCUENTRO', 'SALA'],
}

// Rol → etapas que puede guardar
const ETAPAS_POR_ROL = {
  asistente:            ['F02_INVENTARIO_CUERPO', 'F03_INVENTARIO_RETOQUE'],
  tanatologo:           ['F04_TANATOPRAXIA', 'F07_SALIDA_NO_CONFORME'],
  asistente_tanatologo: ['F02_INVENTARIO_CUERPO', 'F03_INVENTARIO_RETOQUE', 'F04_TANATOPRAXIA', 'F06_ENCOFRADO', 'F05_ENTREGA', 'F07_SALIDA_NO_CONFORME', 'F08_DESINFECCION'],
  // La supervisora no encofra: eso lo hace el asistente de tanatólogo. Pero
  // sí saca el caso de ENCOFRADO hacia ENCUENTRO, y para eso no necesita poder
  // guardar el F-06 — la transición exige que esté cerrado, no quién lo cerró.
  supervisora:          ['F05_ENTREGA', 'F07_SALIDA_NO_CONFORME'],
  asesor:               ['F02_INVENTARIO_CUERPO', 'F03_INVENTARIO_RETOQUE', 'F05_ENTREGA', 'F08_DESINFECCION'],
  coordinador:          ['F02_INVENTARIO_CUERPO', 'F03_INVENTARIO_RETOQUE', 'F08_DESINFECCION'],
  admin:                ['F02_INVENTARIO_CUERPO', 'F03_INVENTARIO_RETOQUE', 'F04_TANATOPRAXIA', 'F06_ENCOFRADO', 'F05_ENTREGA', 'F07_SALIDA_NO_CONFORME', 'F08_DESINFECCION'],
}

// Etapas requeridas para cerrar cada estado por rol.
// Flujo: ENCOFRADO(F06) → ENCUENTRO(F05) → SALA (manual) → APROBACION.
// F-03 no se exige para empezar a preservar —son las prendas de retoque que
// trae la familia y pueden llegar más tarde—, pero sí para encofrar: al cerrar
// el cofre ya no hay manera de inventariar lo que el ser querido lleva puesto.
const ETAPAS_PARA_CERRAR = {
  asistente:            { ASISTENCIA:   ['F02_INVENTARIO_CUERPO', 'F08_DESINFECCION'] },
  tanatologo:           { PRESERVACION: ['F04_TANATOPRAXIA', 'F03_INVENTARIO_RETOQUE'] },
  asistente_tanatologo: { ASISTENCIA:   ['F02_INVENTARIO_CUERPO', 'F08_DESINFECCION'],
                          PRESERVACION: ['F04_TANATOPRAXIA', 'F03_INVENTARIO_RETOQUE'],
                          ENCOFRADO:    ['F06_ENCOFRADO'],
                          ENCUENTRO:    ['F05_ENTREGA'] },
  // ENCOFRADO con F06 se queda a propósito aunque ella no pueda diligenciarlo:
  // es lo que le exige el encofrado cerrado para poder avanzar a ENCUENTRO.
  supervisora:          { ENCOFRADO:    ['F06_ENCOFRADO'],
                          ENCUENTRO:    ['F05_ENTREGA'],
                          SALA:         [] },
  asesor:               { ENCUENTRO:    ['F05_ENTREGA'] },
  admin:                { ASISTENCIA:   ['F02_INVENTARIO_CUERPO', 'F08_DESINFECCION'],
                          PRESERVACION: ['F04_TANATOPRAXIA', 'F03_INVENTARIO_RETOQUE'],
                          ENCOFRADO:    ['F06_ENCOFRADO'],
                          ENCUENTRO:    ['F05_ENTREGA'],
                          SALA:         [],
                          APROBACION:   [] },
}

// Requisitos para salir de cada estado, sin distinguir rol.
// Se derivan de ETAPAS_PARA_CERRAR, que los repite por rol con los mismos
// valores: qué etapas se exigen es una regla del proceso, no un permiso.
const REQUISITOS_CIERRE = Object.values(ETAPAS_PARA_CERRAR).reduce((acc, porEstado) => {
  for (const [estado, etapas] of Object.entries(porEstado)) acc[estado] = etapas
  return acc
}, {})

const ETIQUETA_ETAPA = {
  F02_INVENTARIO_CUERPO:  'F-02 Inventario recibido',
  F03_INVENTARIO_RETOQUE: 'F-03 Inventario retoque',
  F04_TANATOPRAXIA:       'F-04 Tanatopraxia',
  F05_ENTREGA:            'F-05 Encuentro',
  F06_ENCOFRADO:          'F-06 Encofrado',
  F07_SALIDA_NO_CONFORME: 'F-07 Salida no conforme',
  F08_DESINFECCION:       'Desinfección del vehículo',
}

/**
 * Si hubo un vehículo nuestro que desinfectar.
 *
 * Son dos casos distintos los que dicen que no. Con un asistente externo sí
 * hubo traslado, pero en un vehículo que no es de la empresa; su parte es el
 * inventario. Y cuando el Ser Querido viene desde otra ciudad no hubo traslado
 * nuestro en absoluto: llega al laboratorio por su cuenta.
 *
 * Sin conductor conocido se sigue exigiendo, que es lo que había antes: no
 * saber quién condujo no significa que nadie haya conducido.
 */
function hayVehiculoQueDesinfectar(caso) {
  if (caso?.viene_otra_ciudad) return false
  if (caso?.conductor_rol === 'asistente') return false
  return true
}

/**
 * Requisitos efectivos para salir de `estado`, según cómo llegó el caso.
 *
 * La lista por rol sigue siendo idéntica para todos —es regla del proceso, no
 * permiso—; lo que cambia es el caso concreto.
 */
function requisitosEfectivos(requeridas, estado, caso) {
  if (estado === 'ASISTENCIA' && !hayVehiculoQueDesinfectar(caso))
    return requeridas.filter(e => e !== 'F08_DESINFECCION')
  return requeridas
}

/**
 * Cuando no hubo vehículo nuestro la desinfección no aplica. En vez de dejar
 * la etapa fantasma —vacía y en solo lectura, como si alguien la hubiera
 * cerrado— se registra cerrada diciendo por qué.
 *
 * El motivo se escribe distinto según el caso porque es lo que va a leer quien
 * audite el expediente dentro de un año, y "vehículo externo" y "no hubo
 * traslado nuestro" no son lo mismo.
 *
 * Si ya la diligenciaron, no se toca.
 */
async function registrarDesinfeccionNoAplica(asistenciaId, caso, usuario) {
  if (hayVehiculoQueDesinfectar(caso)) return
  const datos = {
    no_aplica:     true,
    observaciones: caso?.viene_otra_ciudad
      ? 'No aplica desinfección: el Ser Querido llegó al laboratorio desde otra ciudad, sin traslado nuestro.'
      : 'No aplica desinfección: la asistencia se realizó en un vehículo externo.',
  }
  await db.query(
    `INSERT INTO asistencia_etapas (asistencia_id, etapa, datos, usuario_id, completado)
     VALUES (?, 'F08_DESINFECCION', ?, ?, 1)
     ON DUPLICATE KEY UPDATE id = id`,
    [asistenciaId, JSON.stringify(datos), usuario]
  )
}

// Devuelve las etapas que faltan por cerrar para poder salir de `estado`.
async function etapasPendientesPara(asistenciaId, estado) {
  const [[caso]] = await db.query(
    'SELECT conductor_rol, viene_otra_ciudad FROM asistencias WHERE id = ?', [asistenciaId])
  const requeridas = requisitosEfectivos(
    REQUISITOS_CIERRE[estado] || [], estado, caso)
  if (!requeridas.length) return []
  const [filas] = await db.query(
    `SELECT etapa FROM asistencia_etapas
      WHERE asistencia_id = ? AND completado = 1
        AND etapa IN (${requeridas.map(() => '?').join(',')})`,
    [asistenciaId, ...requeridas]
  )
  const cerradas = new Set(filas.map(f => f.etapa))
  return requeridas.filter(e => !cerradas.has(e))
}

// Columnas por las que puede ordenar el listado. Lista blanca: el nombre entra
// en el SQL, así que nunca se interpola lo que llegue por query.
const ORDEN_ESTADOS = ['NUEVO', 'ASISTENCIA', 'PRESERVACION', 'ENCOFRADO', 'ENCUENTRO',
                       'SALA', 'APROBACION', 'CERRADO', 'RECHAZADO', 'DESISTIDO']
const COLUMNAS_ORDEN = {
  codigo:             'codigo',
  contrato:           'contrato',
  nombre_ser_querido: 'nombre_ser_querido',
  nombre_contacto:    'nombre_contacto',
  lugar_asistencia:   'lugar_asistencia',
  // El estado ordena por avance del proceso: alfabéticamente "APROBACION" iría
  // antes que "NUEVO" y no diría nada.
  estado:             `FIELD(estado, ${ORDEN_ESTADOS.map(e => `'${e}'`).join(', ')})`,
  created_at:         'created_at',
}

/**
 * Rol del conductor asignado, resuelto contra el directorio en el momento de
 * asignarlo y guardado en la asistencia.
 *
 * No se consulta en cada guardado a propósito: de ese rol depende si se exige
 * la desinfección, y esa validación corre cuando el asistente cierra la etapa
 * —en la calle, con mala señal—. Si el AD no contesta en ese momento, la regla
 * no debería cambiar de parecer.
 */
async function rolDelConductor(conductorId) {
  const sam = String(conductorId ?? '').trim()
  if (!sam) return null
  try {
    const u = await buscarUsuarioPorSam(sam)
    return u?.rol || null
  } catch (err) {
    console.warn('[asistencias] rolDelConductor:', err.message)
    return null
  }
}

// Transiciones del flujo
const TRANSICIONES = {
  NUEVO:        { siguiente: 'ASISTENCIA',   roles: ['asesor', 'coordinador', 'admin'] },
  ASISTENCIA:   { siguiente: 'PRESERVACION', roles: ['asistente', 'asistente_tanatologo', 'admin'] },
  PRESERVACION: { siguiente: 'ENCOFRADO',    roles: ['tanatologo', 'asistente_tanatologo', 'admin'] },
  ENCOFRADO:    { siguiente: 'ENCUENTRO',    roles: ['supervisora', 'coordinador', 'asistente_tanatologo', 'admin'] },
  ENCUENTRO:    { siguiente: 'SALA',         roles: ['asesor', 'supervisora', 'coordinador', 'asistente_tanatologo', 'admin'] },
  SALA:         { siguiente: 'APROBACION',   roles: ['supervisora', 'coordinador', 'admin'] },
  APROBACION:   { siguiente: 'CERRADO',      roles: ['coordinador', 'contabilidad', 'admin'] },
}

/** Los casos que no pasan por velación: se saltan el estado SALA. */
function sinVelacion(a) {
  return !!(a?.traslado_otra_ciudad || a?.destino_final_directo)
}

/**
 * Transición que le toca a una asistencia, que no siempre es la del mapa.
 *
 * Hay dos casos sin velación aquí: el traslado a otra ciudad, donde el
 * homenaje es de otra funeraria, y el destino final directo, donde la familia
 * decide no velar. En los dos el caso va del encuentro directo a aprobación.
 */
function transicionDe(asistencia) {
  const base = TRANSICIONES[asistencia?.estado]
  if (!base) return null
  if (asistencia.estado === 'ENCUENTRO' && sinVelacion(asistencia))
    return { ...base, siguiente: 'APROBACION' }
  return base
}

/** ¿La asistencia tiene velación registrada, en sala o en residencia? */
async function tieneVelacion(asistenciaId) {
  const [[r]] = await db.query(
    `SELECT EXISTS(SELECT 1 FROM homenajes_sala      WHERE asistencia_id = ?)
         OR EXISTS(SELECT 1 FROM homenajes_residencia WHERE asistencia_id = ?) AS hay`,
    [asistenciaId, asistenciaId]
  )
  return !!r.hay
}

/**
 * El pedazo de WHERE que decide si un evento de portería es de esta asistencia
 * —es decir: si EL SER QUERIDO DE ESTE CASO IBA EN ESE VEHÍCULO—.
 *
 * Esa es la pregunta que responde, y conviene tenerla clara porque NO es la
 * misma que «¿este movimiento es del caso?». Un vehículo que sale a la misa de
 * las exequias también es un movimiento del caso, pero el Ser Querido ya no
 * está en el laboratorio: para eso está EVENTO_ES_DEL_CASO, acá abajo, que
 * amplía este fragmento sin reemplazarlo. Los dos conviven a propósito y la
 * diferencia está medida contra producción (ver el comentario de allá).
 *
 * Portería puede registrar UN solo evento para varios Seres Queridos —un
 * vehículo que trae dos— y es una función deliberada de ese módulo:
 * `asistencia_ids` admite hasta 10 (su openapi.yaml), `asistencia_id` guarda
 * solo el PRIMERO y los demás quedan en `referencia_snapshot.$.asistencias[].id`
 * (migración 010 del módulo de Portería, textual). Mirar solo `asistencia_id`
 * deja al segundo Ser Querido del vehículo sin su ingreso y sin sus salidas:
 * no ve el renglón del F-01, no ve el bloque del F-90 y —lo grave— no puede
 * avanzar a PRESERVACION, con un aviso que le pide a portería registrar una
 * llegada que portería ya registró. Bloqueo sin salida.
 *
 * Por eso el fragmento vive en UNA constante y lo usan los tres lugares que
 * leen `por_eventos` (el portón, /ingreso-porteria y /eventos-porteria, este
 * último a través de EVENTO_ES_DEL_CASO): si uno reconociera el JSON y otro
 * no, la pantalla diría «falta el ingreso» y apagaría el botón sobre un caso
 * que el backend sí deja pasar —se cambiaría un bloqueo por otro—. Teniéndolo
 * acá no se pueden separar por descuido.
 *
 * Se usa JSON_TABLE dentro de un EXISTS, y no
 * `JSON_CONTAINS(referencia_snapshot->'$.asistencias[*].id', CAST(? AS JSON))`,
 * por tres razones medidas contra la base (MySQL 8.0.46):
 *   1. `referencia_snapshot` es nullable y hoy está en NULL en 210 de 341
 *      eventos; además los registros de un solo Ser Querido no traen la clave
 *      `asistencias`. En los tres casos JSON_CONTAINS devuelve NULL, no 0:
 *      lógica de tres valores dentro de un OR, que hoy excluye bien pero se
 *      vuelve una trampa el día que alguien la envuelva en un NOT. JSON_TABLE
 *      no produce filas y el EXISTS vale 0, siempre.
 *   2. El id llega por la URL como string y JSON_CONTAINS obliga a
 *      `CAST(? AS JSON)`, que con un id no numérico revienta con
 *      ER_INVALID_JSON_TEXT_IN_PARAM: un 500 donde debería haber un 404.
 *      Acá la comparación es BIGINT = ?, y MySQL convierte el string solo
 *      (verificado: '10' matchea el entero 10, y '1' NO matchea 10 ni 12).
 *   3. Es el estilo que el propio módulo de Portería usa sobre esta misma ruta
 *      del JSON en su vista `v_por_movimientos` (migración 010): una sola forma
 *      de leer el mismo dato.
 *
 * Lleva DOS parámetros, el mismo id de asistencia en los dos, siempre
 * parametrizado y nunca interpolado.
 *
 * Acá solo se LEE `por_eventos`, del módulo de Portería: ni se escribe ni se
 * toca su esquema.
 */
const EVENTO_ES_DE_LA_ASISTENCIA = `(e.asistencia_id = ?
                         OR EXISTS(SELECT 1
                                     FROM JSON_TABLE(e.referencia_snapshot, '$.asistencias[*]'
                                            COLUMNS (asistencia_id BIGINT PATH '$.id')) ja
                                    WHERE ja.asistencia_id = ?))`

/**
 * El pedazo de WHERE que decide si un evento de portería es UN MOVIMIENTO DE
 * ESTE CASO, que es una pregunta más ancha que la de arriba.
 *
 * Amplía EVENTO_ES_DE_LA_ASISTENCIA —no lo reemplaza, lo envuelve— con la
 * tercera forma en que portería ata un evento a un caso: por la exequia.
 * Cuando el motivo es EXEQUIAS, su resolutor de referencia llena `exequia_id`
 * y deja `asistencia_id` en NULL (es textual en
 * `src/porteria/services/detalleEvento.js`, caso 'EXEQUIA': parte de
 * SIN_REFERENCIA, que trae `asistencia_id: null`, y solo escribe `exequia_id`).
 * Y la exequia sí sabe de quién es: `exequias.asistencia_id`.
 *
 * Lo que costaba no mirar ahí, medido hoy contra producción:
 *
 *   motivo                      solo asist.  solo exequia  ambos  total
 *   EXEQUIAS                              0           181      2    183
 *   SERES_QUERIDOS                      196             0      0    196
 *   TRASLADO_SERES_QUERIDOS             108             0      0    108
 *   SERES_QUERIDOS_TERCERIZADA           45             0      0     45
 *
 * O sea: 181 eventos de exequias —los movimientos del vehículo del sepelio, lo
 * más pertinente del F-90— no se veían NUNCA desde el caso. Son 124 salidas y
 * 57 ingresos sobre 114 exequias. El caso raro son 2 eventos (916 y 929, los
 * dos de la asistencia 612) que traen los DOS campos; se verificó que ahí la
 * exequia pertenece a la misma asistencia, así que las dos ramas apuntan al
 * mismo caso y no hay contradicción.
 *
 * El OR no duplica filas: las tres ramas son predicados del WHERE (dos EXISTS,
 * que son semi-joins), no JOINs, así que un evento que cumpla las tres sale una
 * sola vez. Verificado contra producción con la asistencia 612: el evento 916
 * aparece UNA vez aunque lo aten `asistencia_id` y `exequia_id` a la vez.
 *
 * NO se filtra por `x.estado`. Una exequia cancelada igual tuvo movimientos
 * registrados, y esconderlos sería borrar de la vista un vehículo que de verdad
 * salió. Hoy no cambia nada —las 114 exequias con eventos están PROGRAMADA, y
 * de las 20 CANCELADA ninguna tiene evento—, pero el día que se cancele una ya
 * usada el F-90 tiene que seguir mostrando lo que ocurrió.
 *
 * Límite conocido que esto NO arregla: 5 eventos (677, 679, 680 con
 * `exequia_id` 533, y 989, 998 con 570) apuntan a exequias que ya no existen en
 * `exequias`. El EXISTS no los encuentra y siguen sin verse desde ningún caso.
 * No se inventa un vínculo para ellos: sin la fila de `exequias` no hay forma
 * de saber de qué asistencia eran.
 *
 * **Por qué esto NO se metió dentro de EVENTO_ES_DE_LA_ASISTENCIA**, que es lo
 * que parecería más limpio: porque esa constante la usan además el portón de
 * PRESERVACION (tieneIngresoPorteria) y el renglón «Ingreso Ser Querido» del
 * F-01 (ingresoPorteria), y para ellos la ampliación es FALSA. Un INGRESO
 * atado a una exequia es el carro fúnebre volviendo del cementerio, no el Ser
 * Querido llegando al laboratorio. Medido: hay 55 ingresos atados solo a una
 * exequia, repartidos en 52 asistencias, y de esas 52 hay 8 que hoy NO tienen
 * ningún ingreso propio —en esas 8 el portón se abriría con el regreso del
 * sepelio y el caso pasaría a PRESERVACION sin que conste nunca a qué hora
 * llegó el Ser Querido, que es exactamente el eslabón que el portón existe para
 * no perder—. Esas 8 son las asistencias 504, 509, 513, 525, 531, 532, 540 y
 * 543. En las otras 44 el ingreso real es más antiguo (verificado: no
 * hay ni un caso donde el ingreso de exequia sea anterior), así que la hora del
 * F-01 no cambiaría, pero el conteo `ingresos` sí: las 44 empezarían a mostrar
 * la advertencia de «más de un ingreso» por un evento que no es un ingreso del
 * Ser Querido, y esa advertencia dejaría de significar algo justo donde hace
 * falta. Por eso son dos constantes y no una, y por eso la de arriba se dejó
 * intacta: la ampliación por exequia vale SOLO para el bloque del F-90.
 *
 * Lleva TRES parámetros, el mismo id de asistencia en los tres, siempre
 * parametrizado y nunca interpolado. El fragmento de arriba va PRIMERO, así que
 * el orden es el suyo (asistencia_id, lista del JSON) y después la exequia.
 *
 * Acá solo se LEE `por_eventos`, del módulo de Portería: ni se escribe ni se
 * toca su esquema. `exequias` sí es tabla de H360, y también solo se lee.
 */
const EVENTO_ES_DEL_CASO = `(${EVENTO_ES_DE_LA_ASISTENCIA}
                         OR EXISTS(SELECT 1
                                     FROM exequias x
                                    WHERE x.id = e.exequia_id
                                      AND x.asistencia_id = ?))`

/**
 * ¿Portería registró el ingreso del Ser Querido?
 *
 * Es el portón para salir de ASISTENCIA. Sin este evento no queda registro de
 * a qué hora llegó el Ser Querido al laboratorio, y el caso avanza a
 * preservación sin ese eslabón: la hora de llegada solo la sabe quien lo
 * recibió en la portería, así que una vez que el caso siguió adelante no hay
 * de dónde reconstruirla —y es justo lo que la familia pregunta—.
 *
 * Mismos filtros que /ingreso-porteria, porque este portón tiene que contar lo
 * mismo que muestra el renglón del F-01: `sentido = 'INGRESO'` y `anulado = 0`.
 * Un ingreso anulado no es un ingreso —portería lo corrigió— y aceptarlo
 * abriría el portón con un evento que el propio módulo ya desconoció.
 *
 * NO se filtra por motivo, igual que /ingreso-porteria: todo INGRESO con
 * `asistencia_id` es del Ser Querido. Y NO hay exención por
 * `viene_otra_ciudad`: el Ser Querido entra físicamente al laboratorio venga de
 * donde venga, y portería puede registrar vehículos de terceros
 * (`tipo_vehiculo` admite PROVEEDOR y PROVEEDOR_ASISTENCIA). No hay ningún caso
 * de otra ciudad creado desde que portería registra, así que exceptuarlos sería
 * inventar la regla; si hiciera falta se decide después, con datos.
 *
 * Tampoco se une con `por_motivos`, que en /ingreso-porteria solo está para
 * nombrar el motivo: acá un `motivo_id` huérfano haría que el JOIN descartara
 * la fila y trabaría un caso que sí tiene ingreso.
 *
 * El registro compartido YA ESTÁ CUBIERTO y dejó de ser un límite conocido:
 * cuando portería mete a varios Seres Queridos en un mismo evento, el portón
 * reconoce también al que quedó en `referencia_snapshot.$.asistencias[].id`
 * (ver EVENTO_ES_DE_LA_ASISTENCIA). Antes solo miraba `asistencia_id` y el
 * segundo Ser Querido del vehículo quedaba frenado sin salida, con un aviso
 * que le pedía a portería registrar una llegada que ya estaba registrada. Los
 * tres lugares que leen `por_eventos` comparten el mismo fragmento, así que el
 * portón y el renglón del F-01 siguen diciendo lo mismo.
 *
 * USA EVENTO_ES_DE_LA_ASISTENCIA Y NO EVENTO_ES_DEL_CASO, a propósito. El F-90
 * amplió su match para ver también los eventos atados por `exequia_id`; acá esa
 * ampliación sería FALSA y hay que no caer en unificarlas «para que las tres
 * consultas queden iguales». Un INGRESO atado a una exequia es el carro fúnebre
 * volviendo del cementerio, no el Ser Querido llegando al laboratorio. Medido:
 * 55 ingresos atados solo a una exequia en 52 asistencias, y en 8 de esas 52 no
 * hay ningún ingreso propio: ahí este portón se abriría con el regreso del
 * sepelio y el caso pasaría a PRESERVACION sin que quede nunca a qué hora llegó
 * el Ser Querido —el eslabón que este portón existe para no perder—.
 *
 * Medido contra producción: portería empezó a registrar alrededor del 25-26 de
 * noviembre de 2026 —antes de eso ningún caso tiene evento— y desde entonces 29
 * de los últimos 36 avances a PRESERVACION tenían ingreso. Los 7 que este
 * portón habría frenado son casos en que portería no registró (varios de
 * madrugada, tres con conductor externo), no exenciones legítimas: ahí frenar
 * es el punto.
 *
 * Acá solo se LEE `por_eventos`, del módulo de Portería: ni se escribe ni se
 * toca su esquema.
 */
async function tieneIngresoPorteria(asistenciaId) {
  const [[r]] = await db.query(
    `SELECT EXISTS(SELECT 1 FROM por_eventos e
                    WHERE ${EVENTO_ES_DE_LA_ASISTENCIA}
                      AND e.sentido = 'INGRESO'
                      AND e.anulado = 0) AS hay`,
    [asistenciaId, asistenciaId]
  )
  return !!r.hay
}

/**
 * ¿La velación de la asistencia ya terminó?
 *
 * Cada formato cierra con su propia palabra —el R-22 de sala en FINALIZADO, el
 * R-29 de residencia en COMPLETADO— y los dos ENUM son distintos, así que hay
 * que preguntar por el valor de cada uno.
 *
 * La salida registrada de sala no cuenta a propósito: el ser querido ya salió,
 * pero el formato sigue abierto y el checklist se puede seguir llenando. Es
 * finalizarlo lo que da la velación por terminada, y es ahí donde hoy se
 * intenta pasar la asistencia a aprobación.
 */
async function velacionFinalizada(asistenciaId) {
  const [[r]] = await db.query(
    `SELECT EXISTS(SELECT 1 FROM homenajes_sala
                    WHERE asistencia_id = ? AND estado = 'FINALIZADO')
         OR EXISTS(SELECT 1 FROM homenajes_residencia
                    WHERE asistencia_id = ? AND estado = 'COMPLETADO') AS hay`,
    [asistenciaId, asistenciaId]
  )
  return !!r.hay
}

/**
 * Cierre rezagado de la velación: la asistencia entra a SALA con el homenaje
 * ya finalizado, así que pasa de una a APROBACION.
 *
 * Al finalizar el homenaje ya se intenta ese avance, pero el intento es único.
 * Si en ese momento la asistencia todavía no había llegado a SALA —porque el
 * estado se mueve en otra pantalla y a veces va un día atrás—, avanzarPorEvento
 * lo rechaza con «está en ENCUENTRO y desde ahí no pasa a APROBACION» y nadie
 * lo vuelve a intentar: la velación terminó, el checklist está lleno, y el caso
 * queda esperando que alguien lo mueva a mano. Ya pasó dos veces.
 *
 * Esto es el complemento de ese intento, no su reemplazo: el camino normal
 * —velación que finaliza con el caso ya en SALA— sigue resolviéndose allá.
 *
 * Nunca lanza. Entrar a SALA es lo que pidió quien está en la pantalla y tiene
 * que funcionar aunque este avance de cortesía falle.
 */
async function avanzarSiLaVelacionYaCerro(asistenciaId, { usuario, nombre } = {}) {
  try {
    if (!(await velacionFinalizada(asistenciaId))) return null
    return await avanzarPorEvento(asistenciaId, 'APROBACION', {
      usuario, nombre,
      comentario: 'La velación ya estaba finalizada al entrar a sala',
    })
  } catch (err) {
    console.warn('[asistencias] avanzarSiLaVelacionYaCerro:', err.message)
    return null
  }
}

// Helper: insertar registro en historial con nombre completo del usuario
async function insertarHistorial(asistencia_id, estado_desde, estado_hasta, usuario_id, nombre_usuario, comentario = null) {
  await db.query(
    `INSERT INTO asistencia_historial
     (asistencia_id, estado_desde, estado_hasta, usuario_id, nombre_usuario, comentario)
     VALUES (?,?,?,?,?,?)`,
    [asistencia_id, estado_desde, estado_hasta, usuario_id, nombre_usuario || null, comentario]
  )
}

// Devuelve el próximo código H360-YYYY-####. Usa MAX del sufijo real, no COUNT,
// para no colisionar con huecos (borrados) ni con secuencias mixtas.
async function generarCodigo() {
  const year = new Date().getFullYear()
  const [rows] = await db.query(
    `SELECT COALESCE(MAX(CAST(SUBSTRING_INDEX(codigo, '-', -1) AS UNSIGNED)), 0) AS maxNum
     FROM asistencias
     WHERE codigo LIKE ?`,
    [`H360-${year}-%`]
  )
  const n = (Number(rows[0].maxNum) + 1).toString().padStart(4, '0')
  return `H360-${year}-${n}`
}

// GET /asistencias
/**
 * Qué casos le pertenecen a un rol operativo. Se usa en el listado y en el
 * resumen para que los números del tablero coincidan con lo que la persona ve.
 *
 * No incluye el recorte por estado que hace el listado cuando no se pide uno:
 * ese es el "qué muestro primero" de esa pantalla, y aplicado a un resumen por
 * estado dejaría en cero todo lo demás.
 */
function condicionesDePertenencia(rol, usuario) {
  // El asistente externo conduce y asiste: su caso es donde lo asignaron como
  // conductor. Se conservan también los que ya trabajó, para que nada
  // desaparezca a medio camino.
  if (rol === 'asistente')  return ['(conductor_id = ? OR asistente_id = ?)', [usuario, usuario]]
  if (rol === 'tanatologo') return ['(tanatologo_id = ? OR tanatologo_id IS NULL)', [usuario]]
  return [null, []]
}

// GET /asistencias/resumen — conteos para el tablero.
// El tablero contaba sobre el listado paginado, así que solo veía las 20 más
// recientes: los estados viejos (APROBACION, CERRADO) salían en cero.
async function resumen(req, res, next) {
  try {
    const { rol, usuario } = req.user
    const [cond, params] = condicionesDePertenencia(rol, usuario)
    const where = cond ? `WHERE ${cond}` : ''

    const [filas] = await db.query(
      `SELECT estado, COUNT(*) total FROM asistencias ${where} GROUP BY estado`, params)
    const por_estado = Object.fromEntries(filas.map(f => [f.estado, f.total]))

    const [[{ cerradas_mes }]] = await db.query(
      `SELECT COUNT(*) AS cerradas_mes FROM asistencias
        ${where ? where + ' AND' : 'WHERE'} estado = 'CERRADO'
          AND YEAR(COALESCE(closed_at, updated_at)) = YEAR(CURDATE())
          AND MONTH(COALESCE(closed_at, updated_at)) = MONTH(CURDATE())`, params)

    res.json({
      por_estado,
      cerradas_mes,
      total: filas.reduce((a, f) => a + f.total, 0),
    })
  } catch (err) { next(err) }
}

async function listar(req, res, next) {
  try {
    const { estado, identificacion, q, fecha_desde, fecha_hasta, cerrado_mes, orden, dir, page = 1, limit = 20 } = req.query
    const offset = (page - 1) * limit
    const { rol, usuario } = req.user

    let conditions = []
    const params   = []

    // Filtrar por rol operativo
    const [condRol, paramsRol] = condicionesDePertenencia(rol, usuario)
    if (condRol) { conditions.push(condRol); params.push(...paramsRol) }

    if (rol === 'asistente') {
      if (!estado) { conditions.push("estado IN ('NUEVO','ASISTENCIA')") }
    } else if (rol === 'tanatologo') {
      if (!estado) {
        // También ver casos en ENCOFRADO con salida no conforme pendiente (F-07)
        conditions.push(`(estado = 'PRESERVACION' OR EXISTS (
          SELECT 1 FROM asistencia_etapas ae
          WHERE ae.asistencia_id = asistencias.id
            AND ae.etapa = 'F07_SALIDA_NO_CONFORME'
            AND ae.completado = 0
        ))`)
      }
    } else if (rol === 'asistente_tanatologo') {
      if (!estado) { conditions.push("estado IN ('ASISTENCIA','PRESERVACION','ENCOFRADO')") }
    }
    // La supervisora no lleva filtro por defecto: necesita encontrar cualquier
    // caso para hacerle el encuentro, y el que tenía dejaba "Todos los estados"
    // mostrando solo tres. Su vista enfocada sigue siendo Mis asistencias, que
    // pide los estados explícitamente.

    if (estado) {
      // Soporta un solo estado ('PRESERVACION') o varios separados por coma ('PRESERVACION,ENCOFRADO')
      const estados = String(estado).split(',').map(s => s.trim()).filter(Boolean)
      if (estados.length === 1) {
        conditions.push('estado = ?'); params.push(estados[0])
      } else if (estados.length > 1) {
        conditions.push(`estado IN (${estados.map(() => '?').join(',')})`)
        params.push(...estados)
      }
    }
    if (identificacion){ conditions.push('identificacion LIKE ?'); params.push(`%${identificacion}%`) }
    if (q) {
      const term = `%${q}%`
      conditions.push('(codigo LIKE ? OR nombre_ser_querido LIKE ? OR identificacion LIKE ? OR contrato LIKE ?)')
      params.push(term, term, term, term)
    }
    if (fecha_desde)   { conditions.push('DATE(created_at) >= ?'); params.push(fecha_desde) }
    if (fecha_hasta)   { conditions.push('DATE(created_at) <= ?'); params.push(fecha_hasta) }

    // El dashboard cuenta "Cerrado/mes" con la fecha de cierre, no la de
    // creación. Sin este filtro la tarjeta diría 30 y la lista traería 400.
    if (cerrado_mes === '1') {
      conditions.push(`YEAR(COALESCE(closed_at, updated_at)) = YEAR(CURDATE())
                   AND MONTH(COALESCE(closed_at, updated_at)) = MONTH(CURDATE())`)
    }

    const where = conditions.length ? 'WHERE ' + conditions.join(' AND ') : ''

    // `id` de desempate: sin él, dos filas con el mismo valor pueden cambiar de
    // posición entre páginas y "Cargar más" repetiría o se saltaría registros.
    const columna   = COLUMNAS_ORDEN[orden] || COLUMNAS_ORDEN.created_at
    const direccion = String(dir).toLowerCase() === 'asc' ? 'ASC' : 'DESC'
    const orderBy   = `ORDER BY ${columna} ${direccion}, id ${direccion}`

    const [rows] = await db.query(
      `SELECT id, codigo, estado, nombre_ser_querido, identificacion, contrato,
              nombre_contacto, telefono_contacto, lugar_asistencia, causa_fallecimiento,
              conductor, asesor_id, asistente_id, tanatologo_id,
              -- La trae el listado porque los formularios de homenaje precargan
              -- la cita ya registrada cuando el caso vela dos veces.
              fecha_hora_encuentro,
              motivo_desistimiento, desistido_por, desistido_por_nombre, desistido_at,
              created_at, updated_at,
              sin_exequias_motivo, sin_exequias_por, sin_exequias_por_nombre, sin_exequias_at,
              -- Qué le falta al caso. Una exequia cancelada no cuenta: vuelve a
              -- quedar sin programar. Las marcadas "no requiere exequias" no
              -- faltan: alguien ya decidió que no van a tenerla.
              (sin_exequias_at IS NULL
               AND NOT EXISTS (SELECT 1 FROM exequias e
                                WHERE e.asistencia_id = asistencias.id AND e.estado <> 'CANCELADA'))
                AS pendiente_exequia,
              NOT EXISTS (SELECT 1 FROM homenajes_sala hs WHERE hs.asistencia_id = asistencias.id)
                AND NOT EXISTS (SELECT 1 FROM homenajes_residencia hr WHERE hr.asistencia_id = asistencias.id)
                AS pendiente_velacion
       FROM asistencias ${where}
       ${orderBy} LIMIT ? OFFSET ?`,
      [...params, parseInt(limit), parseInt(offset)]
    )
    const [[{ total }]] = await db.query(`SELECT COUNT(*) as total FROM asistencias ${where}`, params)

    res.json({ data: rows, total, page: parseInt(page), limit: parseInt(limit) })
  } catch (err) { next(err) }
}

// GET /asistencias/:id
async function obtener(req, res, next) {
  try {
    const [rows] = await db.query('SELECT * FROM asistencias WHERE id = ?', [req.params.id])
    if (!rows.length) return res.status(404).json({ mensaje: 'Asistencia no encontrada' })

    const asistencia = rows[0]

    const [etapas]      = await db.query('SELECT * FROM asistencia_etapas WHERE asistencia_id = ?', [req.params.id])
    const [aprobaciones]= await db.query('SELECT * FROM asistencia_aprobaciones WHERE asistencia_id = ?', [req.params.id])
    const [historial]   = await db.query(
      'SELECT * FROM asistencia_historial WHERE asistencia_id = ? ORDER BY created_at ASC', [req.params.id]
    )

    asistencia.etapas      = etapas
    asistencia.aprobaciones= aprobaciones
    asistencia.historial   = historial

    // Qué falta para poder salir del estado actual. Va aquí para que la vista
    // lo muestre sin reimplementar la regla: la autoridad sigue siendo el
    // backend, que la vuelve a comprobar al avanzar.
    const pendientes = await etapasPendientesPara(asistencia.id, asistencia.estado)
    asistencia.etapas_pendientes = pendientes.map(e => ({ etapa: e, label: ETIQUETA_ETAPA[e] || e }))

    res.json(asistencia)
  } catch (err) { next(err) }
}

// GET /asistencias/:id/historial  — trazabilidad independiente
/**
 * GET /asistencias/:id/orden-servicio
 *
 * La cabecera del contrato tal como está en el ERP. No se guarda en H360: se
 * lee cada vez, porque el ERP es donde se corrige y una copia quedaría vieja.
 *
 * Un fallo del ERP no es un fallo de la asistencia: el F-01 debe seguir
 * abriendo, así que se responde 200 con `error` y el frontend lo muestra como
 * un aviso en vez de romper la pantalla.
 */
async function ordenServicioErp(req, res, next) {
  try {
    const [[a]] = await db.query('SELECT contrato FROM asistencias WHERE id = ?', [req.params.id])
    if (!a) return res.status(404).json({ mensaje: 'Asistencia no encontrada' })

    if (!contratoValido(a.contrato))
      return res.json({ contrato: null, orden: null })

    if (!karingsoft.configurado())
      return res.json({ contrato: a.contrato, orden: null, error: 'La conexión al ERP no está configurada' })

    try {
      const orden = await karingsoft.ordenServicio(a.contrato)
      return res.json({ contrato: a.contrato, orden })
    } catch (e) {
      console.warn('[asistencias] ordenServicioErp:', e.message)
      return res.json({ contrato: a.contrato, orden: null, error: 'No se pudo consultar el ERP' })
    }
  } catch (err) { next(err) }
}

/**
 * GET /asistencias/:id/r34 — los R-34 emitidos para el contrato del caso.
 *
 * Es la misma lista que en /r34 sale bajo "Ya emitidos en este contrato", pero
 * entrando por la asistencia: quien sigue el caso quiere ver qué se le
 * contrató a cada proveedor sin tener que acordarse del número de contrato.
 *
 * Se busca por contrato porque esa es la llave del R-34: la tabla no guarda
 * asistencia_id, el documento pertenece al contrato del ERP y no al caso de
 * H360. El número se resuelve aquí, con el id de la asistencia, y no se recibe
 * por parámetro: así nadie se trae los R-34 de un contrato ajeno cambiando la
 * URL.
 *
 * La fecha de entrega se formatea en SQL a texto plano. Es un DATE, y
 * devuelta como objeto Express la serializa en UTC: la pantalla mostraría el
 * día anterior.
 */
async function r34DeLaAsistencia(req, res, next) {
  try {
    const [[a]] = await db.query('SELECT contrato FROM asistencias WHERE id = ?', [req.params.id])
    if (!a) return res.status(404).json({ mensaje: 'Asistencia no encontrada' })

    // Sin contrato no hay nada que buscar. El número se registra en el
    // encuentro (F-05), así que un caso nuevo todavía no lo tiene, y buscar
    // por "0" o "PTE" traería los R-34 de cualquier otro caso con el mismo
    // relleno.
    if (!contratoValido(a.contrato))
      return res.json({ contrato: null, emitidos: [] })

    const [emitidos] = await db.query(
      `SELECT id, consecutivo, grupo, servicio_desc, cantidad, costo,
              proveedor_nit, proveedor_nombre,
              DATE_FORMAT(fecha_entrega, '%Y-%m-%d') AS fecha_entrega,
              hora_prestacion, observaciones,
              autoriza_usuario, autoriza_nombre,
              enviado_at, enviado_a, created_at
         FROM h360_r34
        WHERE contrato = ?
        ORDER BY consecutivo_num DESC`, [a.contrato])

    res.json({ contrato: a.contrato, emitidos })
  } catch (err) { next(err) }
}

/**
 * Los nombres de los porteros, en memoria del proceso.
 *
 * `por_eventos.registrado_por` guarda el usuario de AD en mayúsculas
 * (LBAUTISTA, LMENDOZA…), no el nombre, y resolverlo cuesta un bind LDAP
 * completo. Son un puñado de personas y su nombre no cambia nunca, así que
 * repetir el bind cada vez que alguien abre un F-01 es costo puro.
 *
 * Solo se guardan los aciertos. Cachear el fallo dejaría el usuario crudo en
 * pantalla por toda la vida del proceso aunque el directorio vuelva a los dos
 * minutos; así, el siguiente que abra la pantalla lo vuelve a intentar.
 */
const CACHE_NOMBRES_PORTERIA = new Map()

/**
 * El nombre de quien registró el evento, o el usuario cuando LDAP no lo
 * resuelve: mejor mostrar «LBAUTISTA» que un hueco donde la familia pregunta
 * quién recibió al ser querido.
 *
 * No se intenta por base de datos. Ya se midió: cruzar por prefijo de correo
 * contra `usuarios` resuelve 2 de 5 y deja duplicados, y
 * `asistencia_historial.nombre_usuario` solo cubre usuarios de H360 — los
 * porteros no lo son. LDAP es la única fuente del nombre.
 */
async function nombreDePortero(sam) {
  const clave = String(sam ?? '').trim().toUpperCase()
  if (!clave) return ''
  if (CACHE_NOMBRES_PORTERIA.has(clave)) return CACHE_NOMBRES_PORTERIA.get(clave)

  // buscarUsuarioPorSam ya atrapa sus propios fallos y devuelve null, pero se
  // envuelve igual: un cambio allá no puede tumbar el F-01 de una asistencia.
  let usuario = null
  try {
    usuario = await buscarUsuarioPorSam(clave)
  } catch (e) {
    console.warn('[asistencias] ingresoPorteria LDAP:', e.message)
  }

  const nombre = usuario?.nombre || ''
  if (nombre) CACHE_NOMBRES_PORTERIA.set(clave, nombre)
  return nombre || clave
}

/**
 * GET /asistencias/:id/ingreso-porteria
 *
 * Cuándo entró el ser querido por portería y quién lo registró. Es el dato que
 * el F-01 muestra como «Ingreso Ser Querido».
 *
 * Va aparte del `obtener` de la asistencia a propósito, como /orden-servicio:
 * resolver el nombre de quien registró es una consulta a LDAP, y si el
 * directorio está lento o caído el F-01 tiene que abrir igual. Sin guarda de
 * rol por lo mismo que /orden-servicio: lo ve quien ya puede ver la
 * asistencia, y la hora en que llegó el ser querido no es dato reservado.
 *
 * Decisiones de la consulta, todas medidas contra producción:
 *
 * - Se leen los eventos de `por_eventos`, del módulo de Portería. Acá solo se
 *   lee: ni se escribe ni se toca su esquema.
 * - El evento se reconoce con EVENTO_ES_DE_LA_ASISTENCIA, el mismo fragmento
 *   que usa el portón de PRESERVACION: así entra también el Ser Querido que
 *   llegó en un vehículo compartido y quedó en `$.asistencias[].id` en vez de
 *   en `asistencia_id`. Sin eso el renglón no aparecía y la familia del segundo
 *   Ser Querido se quedaba sin la hora de llegada.
 *   Y NO con EVENTO_ES_DEL_CASO, que es el del F-90 y además mira `exequia_id`:
 *   acá ese match sería falso, porque un INGRESO de exequia es el carro fúnebre
 *   volviendo del cementerio y no la llegada del Ser Querido. Medido: la hora
 *   mostrada no cambiaría —en las 44 asistencias que tienen los dos, el ingreso
 *   real siempre es más antiguo y el ORDER BY ... ASC LIMIT 1 lo elige—, pero
 *   el conteo `ingresos` sí: esas 44 empezarían a mostrar la advertencia de
 *   «más de un ingreso» por un evento que no es un ingreso del Ser Querido, y
 *   la advertencia dejaría de significar algo justo donde hace falta. El
 *   razonamiento completo, con los números, está en EVENTO_ES_DEL_CASO.
 * - `compartido` dice si ese evento trajo a más de un Ser Querido. Es para que
 *   nadie se extrañe de ver un vehículo que además trajo a alguien más, ni
 *   salga a buscar un registro «que falta». Va envuelto en COALESCE porque
 *   `JSON_LENGTH` sobre un snapshot NULL o sin la clave `asistencias` devuelve
 *   NULL, y un null en el JSON de respuesta no es un «no».
 * - `anulado = 0`: un ingreso anulado no es un ingreso. Hoy no hay ninguno
 *   anulado, pero la columna existe y el día que se use mostrar el evento
 *   anulado sería mentirle a la familia. La vista `v_por_movimientos` del
 *   propio módulo filtra igual, pero no sirve acá: no expone `asistencia_id`.
 * - Puede haber más de un INGRESO por asistencia (medido: ~30 eventos en 28
 *   asistencias, 2 marcados inconsistentes). Se muestra el más antiguo, que es
 *   el ingreso real, y se devuelve `ingresos` con cuántos hay para que la
 *   pantalla pueda advertir la anomalía en vez de esconderla. El conteo sale
 *   con COUNT(*) OVER (), que se calcula antes del LIMIT: un solo viaje a la
 *   base.
 * - El conteo `ingresos` sale del MISMO WHERE ampliado, así que cuenta también
 *   los ingresos que el Ser Querido tiene por la lista del JSON: si contara
 *   solo los de `asistencia_id` diría «1 ingreso» mientras muestra uno que no
 *   contó, y la advertencia de la pantalla se callaría justo cuando hace falta.
 *   Verificado contra producción con un caso real de dos ingresos: el conteo y
 *   el evento elegido no cambian respecto de la consulta anterior.
 * - NO se filtra por motivo. Los tres motivos que aparecen atados a una
 *   asistencia son de seres queridos (SERES_QUERIDOS, la tercerizada y el
 *   traslado), así que todo INGRESO con `asistencia_id` es el del ser querido.
 *   El nombre del motivo se devuelve igual: distinguir «tercerizada» es
 *   contexto útil para quien sigue el caso.
 * - `registrado_at` se formatea en SQL. Es un DATETIME y el pool no usa
 *   dateStrings, así que devuelto como objeto Express lo serializa en UTC: un
 *   ingreso de las 14:30 llegaría como 19:30Z y la pantalla mostraría la hora
 *   corrida, o el día anterior si fue de madrugada.
 */
async function ingresoPorteria(req, res, next) {
  try {
    const [[a]] = await db.query('SELECT id FROM asistencias WHERE id = ?', [req.params.id])
    if (!a) return res.status(404).json({ mensaje: 'Asistencia no encontrada' })

    const [filas] = await db.query(
      `SELECT DATE_FORMAT(e.registrado_at, '%Y-%m-%d %H:%i') AS registrado_at,
              e.registrado_por,
              e.inconsistente,
              e.inconsistencia_tipo,
              m.codigo AS motivo_codigo,
              m.nombre AS motivo_nombre,
              COALESCE(JSON_LENGTH(e.referencia_snapshot->'$.asistencias') > 1, 0) AS compartido,
              COUNT(*) OVER () AS ingresos
         FROM por_eventos e
         JOIN por_motivos m ON m.id = e.motivo_id
        WHERE ${EVENTO_ES_DE_LA_ASISTENCIA}
          AND e.sentido = 'INGRESO'
          AND e.anulado = 0
        ORDER BY e.registrado_at ASC, e.id ASC
        LIMIT 1`, [req.params.id, req.params.id])

    // Una asistencia sin evento de portería no es un error: el ser querido
    // todavía no llegó, o llegó antes de que el módulo existiera. Se responde
    // vacío y el F-01 esconde el renglón.
    if (!filas.length) return res.json({ ingreso: null, ingresos: 0 })

    const f = filas[0]
    res.json({
      ingreso: {
        registrado_at:      f.registrado_at,
        registrado_por:     f.registrado_por,
        registrado_nombre:  await nombreDePortero(f.registrado_por),
        motivo_codigo:      f.motivo_codigo,
        motivo_nombre:      f.motivo_nombre,
        inconsistente:      f.inconsistente,
        inconsistencia_tipo: f.inconsistencia_tipo,
        // Un solo renglón más en el F-01 («registrado junto a otro Ser
        // Querido»), no un dato nuevo que haya que cruzar: quién más venía en
        // el vehículo es del caso del otro, no de este.
        compartido:         !!Number(f.compartido),
      },
      ingresos: Number(f.ingresos) || 1,
    })
  } catch (err) { next(err) }
}

/**
 * GET /asistencias/:id/eventos-porteria
 *
 * TODO el registro de portería del caso: cada vez que un vehículo cruzó la
 * portería por este Ser Querido —entrando o saliendo, con cualquier motivo—,
 * con la hora, la placa, quién conducía, quién lo registró y a qué destino iba
 * cuando el evento lo trae. Es lo que muestra el F-90 debajo de las exequias.
 *
 * Antes se llamaba /salidas-porteria y filtraba `sentido = 'SALIDA'`, y ese
 * filtro ESCONDÍA registros que importan. Medido contra producción: de los 60
 * eventos de motivo TRASLADO_SERES_QUERIDOS atados a una asistencia, 23 están
 * registrados como INGRESO, y ninguno de esos 23 se veía en ninguna pantalla.
 * El caso que lo destapó es la asistencia 599 (H360-2026-0556): el bloque
 * mostraba la SALIDA de la recogida —nuestro vehículo saliendo a buscar al Ser
 * Querido— y NO el traslado al destino final, que lo hizo un proveedor
 * (FUNERARIA PAEZ) y quedó como INGRESO. El traslado al destino es justo lo
 * que la familia pregunta.
 *
 * El nombre viejo pasó a ser mentira —ya no son solo salidas— y un nombre que
 * miente es peor que no tenerlo, así que el endpoint es /eventos-porteria y la
 * clave de la respuesta es `eventos`. Consecuencia operativa del renombre: es
 * una PWA, así que un cliente viejo en caché va a seguir pidiendo
 * /salidas-porteria y recibirá 404; su try/catch deja la lista vacía y el
 * bloque simplemente no se pinta hasta que recargue, SIN aviso rojo. Se acepta
 * porque este bloque es solo lectura: no se graba nada ni se pierde nada, y el
 * resto del F-90 abre igual.
 *
 * Endpoint propio, al lado de /ingreso-porteria y por las mismas razones:
 * resuelve nombres por LDAP y el F-90 tiene que abrir aunque el directorio
 * esté lento o caído. Sin guarda de rol, igual que /orden-servicio e
 * /ingreso-porteria: lo ve quien ya puede ver la asistencia, y la hora en que
 * se movió un vehículo no es dato reservado.
 *
 * Decisiones de la consulta, todas medidas contra producción (eventos con
 * asistencia_id, sin anular: SERES_QUERIDOS 82 ingresos / 79 salidas,
 * SERES_QUERIDOS_TERCERIZADA 16 / 6, TRASLADO_SERES_QUERIDOS 23 / 37):
 *
 * - NO se filtra por `sentido`. Es el cambio: el sentido se DEVUELVE para que
 *   la pantalla etiquete cada renglón, pero no decide qué se ve. Un ingreso
 *   escondido es un movimiento del Ser Querido que no quedó a la vista de
 *   nadie.
 * - NO se filtra por motivo, como antes. Los tres motivos que aparecen atados
 *   a una asistencia son de Ser Querido, y el motivo viaja (`codigo` y
 *   `nombre`) porque es el discriminador de QUÉ fue el movimiento: medido,
 *   TRASLADO_SERES_QUERIDOS trae `$.destino` en los 60 casos y los otros dos
 *   no lo traen en ninguno de los 183 — el traslado es el movimiento del Ser
 *   Querido a un destino, los otros son la recogida inicial.
 * - `destino` sale de `referencia_snapshot.$.destino`. Viene solo en los
 *   traslados; en los demás es NULL y la pantalla no pinta el renglón vacío.
 * - Es una LISTA y van todos, en orden ascendente de `registrado_at`, que es
 *   el orden en que ocurrieron: el movimiento más antiguo arriba. En el caso
 *   599 eso deja los tres eventos en su secuencia real —salida de la recogida,
 *   regreso con el Ser Querido, y el traslado del proveedor al día siguiente—.
 * - El evento se reconoce con EVENTO_ES_DEL_CASO, que envuelve el fragmento
 *   EVENTO_ES_DE_LA_ASISTENCIA del portón y de /ingreso-porteria y le suma la
 *   atadura por exequia. Son las TRES formas en que portería ata un evento a un
 *   caso, y hacían falta las tres:
 *     · `asistencia_id`, lo normal;
 *     · la lista `$.asistencias[].id` del snapshot, para el Ser Querido que
 *       viajó en un vehículo compartido y no quedó de primero —sin eso su F-90
 *       salía sin el bloque: el vehículo que lo movió existe y está registrado,
 *       pero su caso no lo veía—;
 *     · `exequia_id` contra `exequias.asistencia_id`, para los eventos de
 *       motivo EXEQUIAS, que portería ata a la exequia y deja con
 *       `asistencia_id` en NULL. Medido hoy: 181 de los 183 eventos de exequias
 *       están así, 124 salidas y 57 ingresos sobre 114 exequias, y NINGUNO se
 *       veía desde el F-90 —justo los movimientos del vehículo del sepelio, lo
 *       más pertinente de esta pestaña—. Solo 2 traen los dos campos.
 *   Por qué esa tercera rama NO se metió dentro de EVENTO_ES_DE_LA_ASISTENCIA,
 *   que es lo que usan el portón de PRESERVACION y el renglón del F-01: está
 *   explicado con los números en el comentario de EVENTO_ES_DEL_CASO. En corto:
 *   un INGRESO de exequia es el carro fúnebre volviendo del cementerio, no el
 *   Ser Querido llegando al laboratorio, y en 8 asistencias abriría el portón
 *   con el evento equivocado.
 * - `anulado = 0`: un evento anulado no ocurrió. Mostrarlo sería contarle a la
 *   familia un movimiento que portería ya corrigió. La vista
 *   `v_por_movimientos` del propio módulo filtra igual, pero no sirve acá: no
 *   expone `asistencia_id`.
 * - Se DEVUELVE `exequia_id` y no se agrupa acá. El agrupado lo hace la
 *   pantalla: los eventos que traen `exequia_id` se pintan dentro de la tarjeta
 *   de su exequia y los que no —los 334 de recogida y traslado, que no tienen
 *   exequia— se quedan en el bloque cronológico. Agrupar en SQL obligaría a
 *   devolver dos listas o un objeto con llaves, y la pantalla tendría que
 *   rearmar el orden igual; una lista plana con el id adentro deja que cada
 *   bloque filtre lo suyo y conserva el orden en una sola pasada.
 *   (Esto corrige lo que decía antes este comentario: `exequia_id` SÍ se llena,
 *   y en 181 eventos es la ÚNICA atadura que tienen.)
 * - No se devuelve `referencia_texto`: es una columna que el módulo de
 *   portería no llena. Pedirla solo daría una columna de guiones.
 * - `registrado_at` se formatea en SQL. Es un DATETIME y el pool no usa
 *   dateStrings, así que devuelto como objeto Express lo serializa en UTC: un
 *   evento de las 14:30 llegaría como 19:30Z y la pantalla mostraría la hora
 *   corrida, o el día anterior si fue de madrugada. El pool no se toca.
 *
 * Acá solo se LEE `por_eventos`, del módulo de Portería: ni se escribe ni se
 * toca su esquema.
 */
async function eventosPorteria(req, res, next) {
  try {
    const [[a]] = await db.query('SELECT id FROM asistencias WHERE id = ?', [req.params.id])
    if (!a) return res.status(404).json({ mensaje: 'Asistencia no encontrada' })

    const [filas] = await db.query(
      `SELECT DATE_FORMAT(e.registrado_at, '%Y-%m-%d %H:%i') AS registrado_at,
              e.registrado_por,
              e.sentido,
              e.placa,
              e.conductor_nombre,
              e.empresa,
              e.kilometraje,
              e.observaciones,
              e.inconsistente,
              e.inconsistencia_tipo,
              m.codigo AS motivo_codigo,
              m.nombre AS motivo_nombre,
              e.exequia_id,
              JSON_UNQUOTE(JSON_EXTRACT(e.referencia_snapshot, '$.destino')) AS destino
         FROM por_eventos e
         JOIN por_motivos m ON m.id = e.motivo_id
        WHERE ${EVENTO_ES_DEL_CASO}
          AND e.anulado = 0
        ORDER BY e.registrado_at ASC, e.id ASC`,
      [req.params.id, req.params.id, req.params.id])

    // Muchos casos no tienen ningún evento de portería: el módulo es nuevo y
    // no todo caso mueve vehículo. No es un error, se responde la lista vacía
    // y el F-90 no pinta el bloque.
    const eventos = []
    for (const f of filas) {
      // En serie y no con Promise.all a propósito: son dos o tres filas, y
      // cuando varios movimientos los registró el mismo portero —lo habitual
      // en la recogida, que sale y vuelve en el mismo turno— el segundo sale
      // del caché en vez de abrir otro bind LDAP.
      eventos.push({
        registrado_at:       f.registrado_at,
        registrado_por:      f.registrado_por,
        registrado_nombre:   await nombreDePortero(f.registrado_por),
        sentido:             f.sentido,
        placa:               f.placa,
        conductor_nombre:    f.conductor_nombre,
        empresa:             f.empresa,
        kilometraje:         f.kilometraje,
        observaciones:       f.observaciones,
        inconsistente:       f.inconsistente,
        inconsistencia_tipo: f.inconsistencia_tipo,
        motivo_codigo:       f.motivo_codigo,
        motivo_nombre:       f.motivo_nombre,
        // De qué exequia es el movimiento, cuando portería lo ató a una. Es lo
        // que le permite al F-90 colgar el movimiento de la tarjeta de SU
        // exequia en vez de dejarlo en el montón cronológico: un caso con dos
        // exequias tiene dos salidas del carro fúnebre y, sin este dato, no hay
        // cómo saber cuál fue a cuál. Viaja como número para que la pantalla
        // pueda compararlo con el id de la tarjeta sin convertir nada, y en
        // NULL en los 334 eventos de recogida y traslado, que no tienen
        // exequia y se quedan en el bloque cronológico.
        exequia_id:          f.exequia_id == null ? null : Number(f.exequia_id),
        // JSON_UNQUOTE de un null de JSON devuelve la CADENA 'null', no NULL.
        // Hoy no pasa (medido: la clave `destino` viene en los 60 traslados y
        // falta en los otros 183 eventos, y una clave ausente sí da NULL),
        // pero si portería empieza a guardar `"destino": null` la pantalla
        // mostraría «Destino: null» a quien sigue el caso. Normalizarlo acá
        // cuesta una línea.
        destino:             f.destino && f.destino !== 'null' ? f.destino : null,
      })
    }

    res.json({ eventos })
  } catch (err) { next(err) }
}

async function obtenerHistorial(req, res, next) {
  try {
    const { id } = req.params
    const [rows] = await db.query('SELECT id FROM asistencias WHERE id = ?', [id])
    if (!rows.length) return res.status(404).json({ mensaje: 'Asistencia no encontrada' })

    const [historial] = await db.query(
      `SELECT id, estado_desde, estado_hasta, usuario_id, nombre_usuario, comentario, created_at
       FROM asistencia_historial
       WHERE asistencia_id = ?
       ORDER BY created_at ASC`,
      [id]
    )
    res.json(historial)
  } catch (err) { next(err) }
}

// GET /asistencias/:id/etapa/:etapa
async function obtenerEtapa(req, res, next) {
  try {
    const { id, etapa } = req.params
    const [rows] = await db.query(
      'SELECT * FROM asistencia_etapas WHERE asistencia_id = ? AND etapa = ?', [id, etapa]
    )
    res.json(rows[0] || null)
  } catch (err) { next(err) }
}

// POST /asistencias
async function crear(req, res, next) {
  try {
    const { usuario, nombre } = req.user
    const {
      nombre_ser_querido, identificacion, contrato, certificado_defuncion,
      peso_aproximado, edad, fecha_fallecimiento, hora_fallecimiento,
      causa_fallecimiento, categoria_sanitaria,
      nombre_contacto, telefono_contacto,
      lugar_asistencia, condiciones_logisticas, conductor, conductor_id, fecha_contacto,
      traslado_otra_ciudad, ciudad_destino, tipo_traslado, destino_final_directo,
      viene_otra_ciudad,
    } = req.body

    /**
     * Cuando el Ser Querido viene desde otra ciudad llega al laboratorio por
     * su cuenta: no hubo traslado nuestro y por lo tanto no hay conductor.
     *
     * Se limpia aquí y no solo en la pantalla porque dejar un conductor en un
     * caso sin traslado no es un detalle cosmético: quien quede ahí pasa a
     * estar a cargo del caso, lo ve en "Mis asistencias" y se le pide la
     * desinfección de un vehículo que nunca usó.
     */
    const sinTrasladoNuestro = !!viene_otra_ciudad
    const conductorNombre = sinTrasladoNuestro ? null : (conductor || null)
    const conductorSam    = sinTrasladoNuestro ? null : (conductor_id || null)

    // El rol se resuelve aquí, una sola vez: de él depende si al cerrar la
    // asistencia se exige la desinfección.
    const conductorRol = sinTrasladoNuestro ? null : await rolDelConductor(conductor_id)

    // Si no se vela aquí, el destino es parte del servicio: hay que saberlo.
    if (traslado_otra_ciudad && !String(ciudad_destino ?? '').trim())
      return res.status(400).json({
        mensaje: 'Indica la ciudad de destino del traslado.',
        campo: 'ciudad_destino',
      })

    // Obligatorio: define la tarifa y a quién se le manda la orden de
    // servicio. Sin él, la orden no sale y nadie se entera.
    if (!TIPOS_TRASLADO.includes(tipo_traslado))
      return res.status(400).json({
        mensaje: 'Indica el tipo de traslado: medicina legal, local o intermunicipal.',
        campo: 'tipo_traslado',
      })

    /**
     * Un mismo Ser Querido no puede tener dos casos vivos a la vez. Ya pasó con
     * el documento 31856441: quedaron dos asistencias abiertas y cada equipo
     * trabajó la suya, así que la familia terminó con dos expedientes del mismo
     * servicio y dos trazas de formatos que nadie sabe cuál vale.
     *
     * Va antes del bucle que genera el código para no quemar un consecutivo
     * H360 en un caso que no se va a crear: los códigos salen de MAX(), y un
     * hueco se nota en la numeración que la familia ve en los documentos.
     *
     * No es un UNIQUE en la tabla a propósito: hoy ya hay cuatro documentos
     * repetidos (tres limpiados a punta de desistir, que es la salida legítima)
     * y un índice único además haría colisionar entre sí las identificaciones
     * vacías, que la columna admite.
     */
    const documento = normalizarDocumento(identificacion)
    if (documento) {
      const [yaExiste] = await db.query(
        `SELECT id, codigo, estado, nombre_ser_querido
           FROM asistencias
          WHERE estado NOT IN (${ESTADOS_QUE_LIBERAN_DOCUMENTO.map(() => '?').join(', ')})
            AND UPPER(REGEXP_REPLACE(COALESCE(identificacion, ''), '[^0-9A-Za-z]', '')) = ?
          ORDER BY id DESC
          LIMIT 1`,
        [...ESTADOS_QUE_LIBERAN_DOCUMENTO, documento]
      )
      if (yaExiste.length) {
        const otra = yaExiste[0]
        // 409 y no 400: el dato no está mal escrito, choca con algo que ya
        // existe. Y se devuelve cuál es, para que la pantalla pueda mandar a la
        // persona a ese caso en vez de dejarla buscándolo a mano.
        return res.status(409).json({
          mensaje: `Ya existe una asistencia con el documento ${String(identificacion).trim()}: ` +
                   `${otra.codigo} (${otra.estado}) — ${otra.nombre_ser_querido}. ` +
                   'Si la anterior se creó por error, hay que desistirla antes de crear esta.',
          campo: 'identificacion',
          asistencia: otra,
        })
      }
    }

    // Reintenta hasta 3 veces si el codigo generado colisiona (race condition
    // entre asesores creando simultaneamente).
    let result, codigo
    for (let intento = 0; intento < 3; intento++) {
      codigo = await generarCodigo()
      try {
        ;[result] = await db.query(
          `INSERT INTO asistencias
           (codigo, nombre_ser_querido, identificacion, contrato, certificado_defuncion,
            peso_aproximado, edad, fecha_fallecimiento, hora_fallecimiento,
            causa_fallecimiento, categoria_sanitaria,
            nombre_contacto, telefono_contacto,
            lugar_asistencia, traslado_otra_ciudad, ciudad_destino, tipo_traslado,
            destino_final_directo, viene_otra_ciudad,
            condiciones_logisticas, conductor, conductor_id, conductor_rol,
            fecha_contacto, asesor_id)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          [
            codigo, normalizarNombre(nombre_ser_querido), identificacion, contrato, certificado_defuncion,
            peso_aproximado, edad || null, fecha_fallecimiento || null, hora_fallecimiento || null,
            causa_fallecimiento, categoria_sanitaria || null,
            nombre_contacto, telefono_contacto,
            lugar_asistencia, traslado_otra_ciudad ? 1 : 0,
            traslado_otra_ciudad ? String(ciudad_destino).trim() : null,
            tipo_traslado,
            destino_final_directo ? 1 : 0, sinTrasladoNuestro ? 1 : 0,
            JSON.stringify(condiciones_logisticas || []),
            conductorNombre, conductorSam, conductorRol,
            fecha_contacto || null, usuario,
          ]
        )
        break
      } catch (err) {
        if (err.code === 'ER_DUP_ENTRY' && intento < 2) {
          console.warn(`[asistencias.crear] codigo duplicado ${codigo}, reintentando…`)
          continue
        }
        throw err
      }
    }

    await insertarHistorial(result.insertId, null, 'NUEVO', usuario, nombre)

    // Aviso operativo. Fire-and-forget: la asistencia ya está creada y un
    // webhook caído no debe afectar la respuesta al asesor.
    gchat.enviarOperaciones([
      `🆕 *Nueva asistencia* ${codigo}`,
      `Ser querido: ${nombre_ser_querido || 's/n'}`,
      identificacion ? `Identificación: ${identificacion}` : null,
      lugar_asistencia ? `Lugar: ${lugar_asistencia}` : null,
      nombre_contacto ? `Contacto: ${nombre_contacto}${telefono_contacto ? ' · ' + telefono_contacto : ''}` : null,
      conductorNombre ? `Conductor: ${conductorNombre}` : null,
      sinTrasladoNuestro ? 'Llega desde otra ciudad: sin traslado nuestro' : null,
      `Registró: ${nombre || usuario}`,
    ].filter(Boolean).join('\n')).catch(() => {})

    glpi.crearTicket({ id: result.insertId, codigo, nombre_ser_querido, lugar_asistencia, nombre_contacto })
      .then(ticketId => {
        if (ticketId) db.query('UPDATE asistencias SET glpi_ticket_id=? WHERE id=?', [ticketId, result.insertId])
      })
      .catch(err => console.warn('[GLPI] crearTicket:', err.message))

    // Si queda a cargo de un asistente externo se le avisa por WhatsApp. La
    // orden de servicio no sale aquí: espera a que él cierre el F-02. No
    // bloquea la creación: lo principal ya quedó guardado.
    const notificacion = await notificarAsignacion(result.insertId, conductorSam)

    const [nueva] = await db.query('SELECT * FROM asistencias WHERE id = ?', [result.insertId])
    res.status(201).json({ ...nueva[0], notificacion })
  } catch (err) { next(err) }
}

// POST /asistencias/:id/actores
// - Llamado por n8n (o admin) con { asistente_id, tanatologo_id } para asignar actores.
// - Llamado por el asesor sin body para avanzar de NUEVO → ASISTENCIA sin pre-asignar
//   (el asistente/tanatólogo que finalmente diligencie F-02/F-04 se auto-asigna).
//   Puede traer `conductor` cuando el F-01 quedó sin él: al despachar ya se sabe
//   quién sale, y es el último momento para registrarlo.
async function asignarActores(req, res, next) {
  try {
    const { id } = req.params
    const { asistente_id, tanatologo_id, conductor, conductor_id } = req.body || {}
    const { usuario, nombre } = req.user

    const [rows] = await db.query('SELECT * FROM asistencias WHERE id = ?', [id])
    if (!rows.length) return res.status(404).json({ mensaje: 'Asistencia no encontrada' })
    if (rows[0].estado !== 'NUEVO')
      return res.status(400).json({ mensaje: 'Solo se puede avanzar en estado NUEVO' })

    const updates = {}
    if (asistente_id)  updates.asistente_id  = asistente_id
    if (tanatologo_id) updates.tanatologo_id = tanatologo_id
    const conductorNuevo = String(conductor ?? '').trim()
    const samNuevo = String(conductor_id ?? '').trim()

    // Este es el otro sitio donde se puede nombrar conductor: al despachar,
    // cuando el F-01 quedó sin él. No aplica si el Ser Querido viene desde
    // otra ciudad, porque entonces no hay traslado que despachar. Se responde
    // en vez de ignorarlo: alguien escribió un nombre y merece saber por qué
    // no quedó guardado.
    if (conductorNuevo && rows[0].viene_otra_ciudad)
      return res.status(400).json({
        mensaje: 'Esta asistencia no lleva conductor: el Ser Querido llega al laboratorio desde otra ciudad.',
        campo: 'conductor',
      })

    if (conductorNuevo) {
      updates.conductor = conductorNuevo
      if (samNuevo) {
        updates.conductor_id  = samNuevo
        updates.conductor_rol = await rolDelConductor(samNuevo)
      }
    }
    // Solo cuando cambia de persona: reasignar al mismo no vuelve a avisar.
    const cambioDeConductor = samNuevo && samNuevo !== rows[0].conductor_id
    updates.estado = 'ASISTENCIA'

    await db.query('UPDATE asistencias SET ? WHERE id = ?', [updates, id])
    const motivo = (asistente_id || tanatologo_id)
      ? `Actores asignados: ${asistente_id || '-'} / ${tanatologo_id || '-'}`
      : `Avanzado a ASISTENCIA por ${nombre || usuario}${conductorNuevo ? ` · Conductor: ${conductorNuevo}` : ''}`
    await insertarHistorial(id, 'NUEVO', 'ASISTENCIA', usuario, nombre, motivo)

    // Igual que al crear: si queda a cargo de un externo, se le avisa.
    const notificacion = cambioDeConductor
      ? await notificarAsignacion(id, samNuevo)
      : null

    const [actualizada] = await db.query('SELECT * FROM asistencias WHERE id = ?', [id])
    res.json({ ...actualizada[0], notificacion })
  } catch (err) { next(err) }
}

// PATCH /asistencias/:id/estado
async function cambiarEstado(req, res, next) {
  try {
    const { id } = req.params
    const { rol, usuario, nombre } = req.user
    const { estado: nuevoEstado, comentario } = req.body

    const [rows] = await db.query('SELECT * FROM asistencias WHERE id = ?', [id])
    if (!rows.length) return res.status(404).json({ mensaje: 'Asistencia no encontrada' })

    const asistencia = rows[0]
    const transicion = transicionDe(asistencia)

    if (!transicion)
      return res.status(400).json({ mensaje: `El estado ${asistencia.estado} no permite avanzar` })
    if (transicion.siguiente !== nuevoEstado)
      return res.status(400).json({ mensaje: `El siguiente estado debe ser ${transicion.siguiente}` })
    if (!transicion.roles.includes(rol))
      return res.status(403).json({ mensaje: `Tu rol (${rol}) no puede ejecutar esta transición` })

    // El avance manual exige las mismas etapas que el cierre automático. Sin
    // esto se podía saltar un formulario obligatorio —p. ej. pasar de
    // PRESERVACION a ENCOFRADO con la tanatopraxia en borrador— y el caso
    // seguía adelante sin que nada lo advirtiera.
    // Pasar a velación sin tener dónde velar deja el caso en un estado que no
    // corresponde a nada. No aplica al traslado a otra ciudad, que no vela aquí.
    if (nuevoEstado === 'SALA' && !(await tieneVelacion(id)))
      return res.status(409).json({
        mensaje: 'Primero registra la velación: un homenaje en sala o en residencia.',
        falta_velacion: true,
      })

    // Salir de ASISTENCIA sin ingreso de portería deja el caso sin el único
    // registro de a qué hora llegó el Ser Querido, y nadie lo puede
    // reconstruir después. Es el botón «Avanzar a PRESERVACION», una de las dos
    // puertas: la otra es el cierre de la última etapa en guardarEtapa, y
    // cerrar solo esta dejaría el control con un agujero.
    // 409 y no 400 por lo mismo que la velación: no es una petición mal armada,
    // es un requisito del proceso que todavía no se cumplió, y la bandera deja
    // que la pantalla lo muestre como requisito pendiente en vez de como error.
    if (nuevoEstado === 'PRESERVACION' && !(await tieneIngresoPorteria(id)))
      return res.status(409).json({
        mensaje: 'Solo puede avanzar cuando el Ser Querido tenga ingreso registrado en portería.',
        falta_ingreso_porteria: true,
      })

    const pendientes = await etapasPendientesPara(id, asistencia.estado)
    if (pendientes.length) {
      const nombres = pendientes.map(e => ETIQUETA_ETAPA[e] || e).join(', ')
      return res.status(409).json({
        mensaje: `No se puede avanzar a ${nuevoEstado}: falta cerrar ${nombres}.`,
        etapas_pendientes: pendientes,
      })
    }

    if (asistencia.estado === 'ASISTENCIA')
      await registrarDesinfeccionNoAplica(id, asistencia, usuario)

    const updates = { estado: nuevoEstado }
    if (nuevoEstado === 'CERRADO') updates.closed_at = new Date()

    await db.query('UPDATE asistencias SET ? WHERE id = ?', [updates, id])
    await insertarHistorial(id, asistencia.estado, nuevoEstado, usuario, nombre, comentario || null)

    const [actualizada] = await db.query('SELECT * FROM asistencias WHERE id = ?', [id])

    // Notificar a GLPI en segundo plano (no bloquear respuesta)
    glpi.notificarTransicion(actualizada[0].glpi_ticket_id, nuevoEstado, actualizada[0])
      .catch(err => console.warn('[GLPI] notificarTransicion:', err.message))

    // Este es el avance manual, y es por donde entraron a SALA los dos casos
    // que quedaron trabados: la velación ya había terminado el día anterior.
    if (nuevoEstado === 'SALA') {
      const rezagado = await avanzarSiLaVelacionYaCerro(id, { usuario, nombre })
      // Se responde el estado real, no el que se pidió: si el caso ya quedó en
      // APROBACION, la pantalla tiene que verlo ahí y no ofrecer avanzarlo otra vez.
      if (rezagado?.ok) {
        const [refrescada] = await db.query('SELECT * FROM asistencias WHERE id = ?', [id])
        if (refrescada.length) return res.json(refrescada[0])
      }
    }

    res.json(actualizada[0])
  } catch (err) { next(err) }
}

// Registra el uso del cofre al completar F-06 (fire-and-forget, no bloquea el guardado)
async function registrarUsoCofre(datos, asistencia_id, usuario_id) {
  const consecutivo = String(datos?.consecutivo_cofre || '').trim()
  const tipo = datos?.destino_final
  if (!consecutivo || !['INHUMACION', 'CREMACION'].includes(tipo)) return

  await db.query(
    `INSERT INTO cofres (consecutivo, ultimo_tipo, veces_usado, primer_uso_at, ultimo_uso_at)
     VALUES (?, ?, 1, NOW(), NOW())
     ON DUPLICATE KEY UPDATE
       veces_usado = veces_usado + 1,
       ultimo_tipo = VALUES(ultimo_tipo),
       ultimo_uso_at = NOW()`,
    [consecutivo, tipo]
  )

  const [rows] = await db.query('SELECT id FROM cofres WHERE consecutivo = ?', [consecutivo])
  if (!rows.length) return
  const cofre_id = rows[0].id

  await db.query(
    `INSERT INTO cofre_usos (cofre_id, asistencia_id, tipo, observaciones, usuario_id)
     VALUES (?,?,?,?,?)`,
    [cofre_id, asistencia_id, tipo, datos?.observaciones || null, usuario_id]
  )
}

// POST /asistencias/:id/etapa
async function guardarEtapa(req, res, next) {
  try {
    const { id } = req.params
    const { etapa, datos, completar: completarRaw = false } = req.body
    const { rol, usuario, nombre } = req.user
    let completar = completarRaw
    let reprocesoDetectado = false

    const permitidas = ETAPAS_POR_ROL[rol] || []
    if (!permitidas.includes(etapa))
      return res.status(403).json({ mensaje: `Tu rol (${rol}) no puede guardar la etapa ${etapa}` })

    const [asist] = await db.query(
      `SELECT estado, certificado_defuncion, contrato, conductor_rol,
              traslado_otra_ciudad, destino_final_directo, viene_otra_ciudad
         FROM asistencias WHERE id = ?`, [id])
    if (!asist.length) return res.status(404).json({ mensaje: 'Asistencia no encontrada' })

    // El certificado de defunción es obligatorio para cerrar F-02: si no vino
    // en F-01, hay que registrarlo aquí.
    if (etapa === 'F02_INVENTARIO_CUERPO' && completar) {
      if (!certificadoValido(asist[0].certificado_defuncion) &&
          !certificadoValido(datos?.certificado_defuncion))
        return res.status(400).json({
          mensaje: `El certificado de defunción debe ser numérico y tener al menos ${MIN_DIGITOS_CERTIFICADO} dígitos.`
        })
    }

    // La desinfección no cierra con campos vacíos. La foto queda fuera a
    // propósito: es el único dato opcional del formulario.
    if (etapa === 'F08_DESINFECCION' && completar) {
      const faltan = [
        ['vehiculo_placa', 'la placa del vehículo'],
        ['frecuencia',     'la frecuencia de limpieza y desinfección'],
        ['observaciones',  'las observaciones'],
        ['foto',           'la foto del vehículo'],
      ].filter(([campo]) => !String(datos?.[campo] ?? '').trim()).map(([, texto]) => texto)

      if (faltan.length)
        return res.status(400).json({
          mensaje: `Falta diligenciar ${faltan.join(', ')}.`,
          campos_faltantes: faltan,
        })
    }

    // El número de contrato es obligatorio para cerrar el encuentro: si la
    // solicitud quedó sin él, hay que registrarlo aquí.
    if (etapa === 'F05_ENTREGA' && completar) {
      if (!contratoValido(asist[0].contrato) && !contratoValido(datos?.contrato))
        return res.status(400).json({
          mensaje: `El número de contrato es obligatorio: al menos ${MIN_LARGO_CONTRATO} caracteres e incluir algún número.`
        })
    }

    // Reproceso: si F-05 marca requiere_reproceso=true al cerrar, no completar y no avanzar
    if (etapa === 'F05_ENTREGA' && completar && datos?.requiere_reproceso === true) {
      completar = false
      reprocesoDetectado = true
    }

    // Salida no conforme pendiente: si al cerrar F-05 (sin reproceso) hay una F-07
    // sin completar, bloquear hasta que se resuelva.
    if (etapa === 'F05_ENTREGA' && completar && datos?.requiere_reproceso !== true) {
      const [f07] = await db.query(
        `SELECT completado FROM asistencia_etapas
         WHERE asistencia_id=? AND etapa='F07_SALIDA_NO_CONFORME'`,
        [id]
      )
      if (f07.length && f07[0].completado !== 1) {
        return res.status(400).json({
          mensaje: 'Hay una salida no conforme pendiente. Resuelve F-07 antes de cerrar el encuentro.'
        })
      }
    }

    // Persistir la etapa
    await db.query(
      `INSERT INTO asistencia_etapas (asistencia_id, etapa, datos, usuario_id, completado)
       VALUES (?,?,?,?,?)
       ON DUPLICATE KEY UPDATE datos=VALUES(datos), usuario_id=VALUES(usuario_id),
         completado=VALUES(completado), updated_at=NOW()`,
      [id, etapa, JSON.stringify(datos), usuario, completar ? 1 : 0]
    )

    // Auto-asignación de responsable según la etapa (solo roles operativos).
    // F02/F03 → asistente_id (inventario); F04 → tanatologo_id (tanatopraxia).
    // Asesor/coordinador pueden llenar F-03 pero NO deben sobrescribir la asignación.
    const rolesOperativos = ['asistente', 'tanatologo', 'asistente_tanatologo', 'admin']
    if (rolesOperativos.includes(rol)) {
      if (etapa === 'F02_INVENTARIO_CUERPO' || etapa === 'F03_INVENTARIO_RETOQUE') {
        await db.query('UPDATE asistencias SET asistente_id=? WHERE id=?', [usuario, id])
      } else if (etapa === 'F04_TANATOPRAXIA') {
        await db.query('UPDATE asistencias SET tanatologo_id=? WHERE id=?', [usuario, id])
      }
    }

    // Certificado de defunción: cuando F-01 quedó sin él, se puede completar
    // desde F-02. El WHERE solo rellena vacíos — sobrescribir uno ya registrado
    // sigue exigiendo reapertura de F-01 con token.
    if (etapa === 'F02_INVENTARIO_CUERPO' && certificadoValido(datos?.certificado_defuncion)) {
      // Rellena el vacío y también reemplaza un valor inválido tipo "0" o "PTE".
      // Un certificado ya válido no se toca: cambiarlo exige reapertura de F-01.
      await db.query(
        `UPDATE asistencias SET certificado_defuncion = ?
          WHERE id = ?
            AND (certificado_defuncion IS NULL
                 OR certificado_defuncion = ''
                 OR certificado_defuncion NOT REGEXP ?)`,
        [String(datos.certificado_defuncion).trim(), id, `^[0-9]{${MIN_DIGITOS_CERTIFICADO},}$`]
      )
    }

    // Contrato: cuando la solicitud quedó sin él, se completa desde el F-05.
    // Como con el certificado, solo rellena vacíos o rellenos inválidos; uno ya
    // registrado se corrige con reapertura del F-01.
    if (etapa === 'F05_ENTREGA' && contratoValido(datos?.contrato) && !contratoValido(asist[0].contrato)) {
      await db.query(
        'UPDATE asistencias SET contrato = ? WHERE id = ?',
        [String(datos.contrato).trim().toUpperCase(), id]
      )
    }

    // Fecha y hora de fallecimiento: el F-01 se llena en la llamada, cuando a
    // veces no se saben. El F-02 las captura junto con el certificado y aquí se
    // rellenan, solo si siguen vacías: corregir una ya registrada exige
    // reapertura del F-01, igual que el certificado.
    if (etapa === 'F02_INVENTARIO_CUERPO') {
      for (const campo of ['fecha_fallecimiento', 'hora_fallecimiento']) {
        const valor = String(datos?.[campo] ?? '').trim()
        if (!valor) continue
        await db.query(
          `UPDATE asistencias SET ${campo} = ? WHERE id = ? AND ${campo} IS NULL`,
          [valor, id]
        )
      }
    }

    // Registro de uso de cofre al completar F-06 (fire-and-forget)
    if (etapa === 'F06_ENCOFRADO' && completar) {
      registrarUsoCofre(datos, id, usuario).catch(e => console.warn('[cofres]', e.message))
    }

    // Orden de servicio: sale cuando el F-02 lo cierra un asistente externo,
    // que es cuando consta quién hizo el traslado. Va sin esperar respuesta a
    // propósito: el externo cierra la etapa desde la calle y no debe quedarse
    // mirando una pantalla porque el webhook del correo tarde. El resultado
    // queda en orden_servicio_* y se ve en el panel del F-01.
    if (etapa === 'F02_INVENTARIO_CUERPO' && completar) {
      enviarOrdenPorCierreF02(id, req.user)
        .catch(e => console.warn('[orden servicio]', e.message))
    }

    // Avance de estado: solo si TODAS las etapas requeridas del estado actual están completas
    if (completar) {
      const estadoActual  = asist[0].estado
      const transicion    = transicionDe(asist[0])
      const estadosPorRol = ESTADOS_POR_ROL[rol] || []
      const requeridas    = requisitosEfectivos(
        (ETAPAS_PARA_CERRAR[rol] || {})[estadoActual] || [], estadoActual, asist[0])

      let puedeAvanzar = true
      if (requeridas.length > 0) {
        const placeholders = requeridas.map(() => '?').join(',')
        const [rows] = await db.query(
          `SELECT etapa FROM asistencia_etapas
           WHERE asistencia_id=? AND completado=1 AND etapa IN (${placeholders})`,
          [id, ...requeridas]
        )
        const completadas = new Set(rows.map(r => r.etapa))
        puedeAvanzar = requeridas.every(e => completadas.has(e))
      }

      // Cerrar una etapa rezagada (p. ej. F-03 cuando el caso ya está en
      // PRESERVACION) no debe empujar el estado: esa etapa no pertenece a los
      // requisitos del estado actual y avanzar dejaría fuera otras pendientes.
      const esDelEstadoActual = requeridas.length === 0 || requeridas.includes(etapa)

      // Cerrar el encuentro empuja a velación; sin velación registrada, no.
      // El mismo criterio que el avance manual, para que no se salte por aquí.
      if (transicion?.siguiente === 'SALA' && !(await tieneVelacion(id))) puedeAvanzar = false

      // Cerrar la última etapa de ASISTENCIA empuja a preservación; sin
      // ingreso de portería, no. Es la segunda puerta y la que más se usa: el
      // caso avanza solo, sin que nadie apriete nada, así que cerrar solo el
      // avance manual habría dejado el control sin efecto en la práctica.
      // Acá no se responde error, a propósito y como la velación: la etapa se
      // guarda y se cierra igual —el asistente ya la diligenció y perder eso
      // sería peor—, lo único que no ocurre es el avance de estado.
      if (transicion?.siguiente === 'PRESERVACION' && !(await tieneIngresoPorteria(id))) puedeAvanzar = false

      if (esDelEstadoActual && puedeAvanzar && transicion && estadosPorRol.includes(estadoActual) && transicion.roles.includes(rol)) {
        if (estadoActual === 'ASISTENCIA')
          await registrarDesinfeccionNoAplica(id, asist[0], usuario)
        await db.query('UPDATE asistencias SET estado=? WHERE id=?', [transicion.siguiente, id])
        await insertarHistorial(id, estadoActual, transicion.siguiente, usuario, nombre)
        glpi.notificarTransicion && glpi.notificarTransicion(null, transicion.siguiente, asist[0])
          .catch(e => console.warn('[GLPI]', e.message))

        // Cerrar el F-05 también mete el caso en SALA, así que el hueco del
        // avance manual existe igual por aquí: si la velación ya terminó, el
        // caso no debe quedarse en SALA esperando que alguien lo note.
        if (transicion.siguiente === 'SALA')
          await avanzarSiLaVelacionYaCerro(id, { usuario, nombre })
      }
    }

    const [actualizada] = await db.query('SELECT * FROM asistencias WHERE id = ?', [id])
    res.json({
      ok: true,
      mensaje: reprocesoDetectado
        ? 'Reproceso registrado — permanece en Encofrado'
        : `Etapa ${etapa} guardada`,
      reproceso: reprocesoDetectado,
      asistencia: actualizada[0],
    })
  } catch (err) { next(err) }
}

// POST /asistencias/:id/aprobar
// POST /asistencias/:id/desistir
// body: { motivo }
// Marca la asistencia como DESISTIDO. Bloquea futura edición.
async function desistir(req, res, next) {
  try {
    const { id } = req.params
    const { usuario, nombre } = req.user
    const { motivo } = req.body || {}

    if (!motivo?.trim() || motivo.trim().length < 5)
      return res.status(400).json({ mensaje: 'El motivo debe tener al menos 5 caracteres.' })

    const [rows] = await db.query('SELECT id, estado FROM asistencias WHERE id = ?', [id])
    if (!rows.length) return res.status(404).json({ mensaje: 'Asistencia no encontrada' })
    if (rows[0].estado === 'CERRADO')
      return res.status(400).json({ mensaje: 'No se puede marcar como desistida una asistencia CERRADA.' })
    if (rows[0].estado === 'DESISTIDO')
      return res.status(400).json({ mensaje: 'La asistencia ya está marcada como desistida.' })

    const estadoAnterior = rows[0].estado
    await db.query(
      `UPDATE asistencias SET
        estado = 'DESISTIDO',
        motivo_desistimiento = ?,
        desistido_por = ?,
        desistido_por_nombre = ?,
        desistido_at = NOW()
       WHERE id = ?`,
      [motivo.trim(), usuario, nombre || null, id]
    )

    await insertarHistorial(id, estadoAnterior, 'DESISTIDO', usuario, nombre,
      `Familia desistió: ${motivo.trim()}`)

    const [updated] = await db.query('SELECT * FROM asistencias WHERE id = ?', [id])
    res.json({ ok: true, asistencia: updated[0] })
  } catch (err) { next(err) }
}

async function aprobar(req, res, next) {
  try {
    const { id } = req.params
    const { rol, usuario, nombre } = req.user
    const { aprobado, comentario } = req.body

    const nivel = rol === 'contabilidad' ? 'contabilidad' : 'coordinador'

    const [rows] = await db.query('SELECT * FROM asistencias WHERE id = ?', [id])
    if (!rows.length) return res.status(404).json({ mensaje: 'Asistencia no encontrada' })
    if (rows[0].estado !== 'APROBACION')
      return res.status(400).json({ mensaje: 'La asistencia no está en estado de aprobación' })

    await db.query(
      `INSERT INTO asistencia_aprobaciones (asistencia_id, nivel, aprobado, usuario_id, comentario, fecha)
       VALUES (?,?,?,?,?,NOW())
       ON DUPLICATE KEY UPDATE aprobado=VALUES(aprobado), usuario_id=VALUES(usuario_id),
         comentario=VALUES(comentario), fecha=NOW()`,
      [id, nivel, aprobado ? 1 : 0, usuario, comentario || null]
    )

    if (!aprobado) {
      await db.query('UPDATE asistencias SET estado=? WHERE id=?', ['RECHAZADO', id])
      await insertarHistorial(id, 'APROBACION', 'RECHAZADO', usuario, nombre, comentario)
    } else {
      const [aprobaciones] = await db.query(
        'SELECT * FROM asistencia_aprobaciones WHERE asistencia_id = ? AND aprobado = 1', [id]
      )
      if (aprobaciones.length >= 2) {
        await db.query('UPDATE asistencias SET estado=?, closed_at=NOW() WHERE id=?', ['CERRADO', id])
        await insertarHistorial(id, 'APROBACION', 'CERRADO', usuario, nombre)
        const [a] = await db.query('SELECT glpi_ticket_id FROM asistencias WHERE id=?', [id])
        if (a[0]?.glpi_ticket_id) glpi.cerrarTicket(a[0].glpi_ticket_id).catch(console.warn)
      }
    }

    const [actualizada] = await db.query('SELECT * FROM asistencias WHERE id = ?', [id])
    res.json(actualizada[0])
  } catch (err) { next(err) }
}

/**
 * POST /:id/nota
 * Agrega una nota/comentario al historial sin cambiar el estado.
 * Útil para que contabilidad registre notas de facturación en casos CERRADOS.
 */
async function agregarNota(req, res, next) {
  try {
    const { id } = req.params
    const { comentario } = req.body
    const { usuario, nombre } = req.user

    if (!comentario?.trim()) {
      return res.status(400).json({ mensaje: 'El comentario es requerido' })
    }

    const [[asistencia]] = await db.query('SELECT estado FROM asistencias WHERE id = ?', [id])
    if (!asistencia) return res.status(404).json({ mensaje: 'Asistencia no encontrada' })

    await insertarHistorial(id, asistencia.estado, asistencia.estado, usuario, nombre, comentario.trim())
    res.json({ ok: true })
  } catch (err) { next(err) }
}

/**
 * Avance de estado disparado por un hecho registrado en otro módulo — hoy,
 * finalizar el homenaje de sala, que da por terminada la velación.
 *
 * No exige el rol de la transición: quien registra el hecho es quien lo vive,
 * y negarlo aquí dejaría el homenaje finalizado con la asistencia atrás sin
 * que nadie lo note. El movimiento queda en el historial con su comentario.
 *
 * Nunca lanza: devuelve { ok, motivo } para que quien llama informe sin
 * perder lo que ya guardó.
 */
async function avanzarPorEvento(asistenciaId, destino, { usuario, nombre, comentario } = {}) {
  try {
    const [[a]] = await db.query('SELECT * FROM asistencias WHERE id = ?', [asistenciaId])
    if (!a) return { ok: false, motivo: 'La asistencia no existe' }
    if (a.estado === destino) return { ok: false, motivo: `ya estaba en ${destino}` }

    const transicion = TRANSICIONES[a.estado]
    if (!transicion || transicion.siguiente !== destino)
      return { ok: false, motivo: `está en ${a.estado} y desde ahí no pasa a ${destino}` }

    const pendientes = await etapasPendientesPara(asistenciaId, a.estado)
    if (pendientes.length)
      return { ok: false, motivo: `falta cerrar ${pendientes.map(e => ETIQUETA_ETAPA[e] || e).join(', ')}` }

    await db.query('UPDATE asistencias SET estado = ? WHERE id = ?', [destino, asistenciaId])
    await insertarHistorial(asistenciaId, a.estado, destino, usuario, nombre, comentario || null)

    glpi.notificarTransicion(a.glpi_ticket_id, destino, { ...a, estado: destino })
      .catch(err => console.warn('[GLPI] notificarTransicion:', err.message))

    return { ok: true, desde: a.estado, hasta: destino }
  } catch (err) {
    console.warn('[asistencias] avanzarPorEvento:', err.message)
    return { ok: false, motivo: err.message }
  }
}

module.exports = { ordenServicioErp, r34DeLaAsistencia, ingresoPorteria, eventosPorteria, listar, resumen, obtener, rolDelConductor, tieneVelacion, tieneIngresoPorteria, obtenerHistorial, obtenerEtapa, crear, asignarActores, cambiarEstado, guardarEtapa, aprobar, agregarNota, desistir, avanzarPorEvento,
  // Se exportan para probarlos: de ellos depende que un caso pueda avanzar, y
  // equivocarse deja a alguien pidiendo un formato que no puede llenar.
  hayVehiculoQueDesinfectar, requisitosEfectivos,
  // El cierre rezagado de la velación. Se exporta para probarlo aparte: qué
  // cuenta como velación terminada es lo que decide si el caso sigue solo
  // hasta aprobación o se queda esperando a que alguien lo mueva a mano.
  velacionFinalizada, avanzarSiLaVelacionYaCerro,
  // Las cuatro tablas que deciden quién puede qué. Se exportan para que las
  // pruebas fijen la matriz: un rol al que se le abre una etapa pero no la
  // transición cierra el formato y deja el caso trabado en el estado, sin que
  // nada lo advierta.
  ESTADOS_POR_ROL, ETAPAS_POR_ROL, ETAPAS_PARA_CERRAR, TRANSICIONES,
  // La regla de «un documento, un caso vivo». Se exportan para que las pruebas
  // fijen qué estados liberan el documento: sumar CERRADO a esa lista volvería
  // a permitir dos expedientes del mismo Ser Querido sin que nada avise.
  normalizarDocumento, ESTADOS_QUE_LIBERAN_DOCUMENTO,
  // El caché de nombres de portería se exporta solo para que las pruebas lo
  // vacíen entre casos: vive en el módulo, así que sin limpiarlo una prueba
  // heredaría el nombre que resolvió la anterior y la del caché pasaría sola.
  CACHE_NOMBRES_PORTERIA }
