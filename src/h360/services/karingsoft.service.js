/**
 * karingsoft.service.js
 * Lectura del ERP (SQL Server) para armar el formato R-13 "Exequias / Bóvedas".
 *
 * Solo consulta: H360 no escribe nada en Karingsoft. El vínculo entre los dos
 * sistemas es el número de contrato, que en el ERP se llama orden_servicio.
 *
 * El pool se crea una vez y se reutiliza; si la conexión se cae, el siguiente
 * llamado la rehace en vez de dejar el servicio inservible hasta reiniciar.
 */
const { malUso } = require('../utils/errores')

/**
 * El driver se carga al usarlo, no al arrancar: si el servidor se despliega sin
 * haber corrido npm install, un require arriba tumbaría todo el backend por una
 * función que casi nadie está usando en ese momento.
 */
let sql = null
function driver() {
  if (!sql) {
    try { sql = require('mssql') }
    catch { throw new Error('Falta la dependencia mssql en el servidor: ejecuta npm install') }
  }
  return sql
}

let poolPromesa = null

function configurado() {
  return !!(process.env.KS_HOST && process.env.KS_DATABASE && process.env.KS_USER)
}

async function obtenerPool() {
  if (!configurado()) throw new Error('La conexión al ERP no está configurada (KS_HOST, KS_DATABASE, KS_USER)')
  if (!poolPromesa) {
    poolPromesa = driver().connect({
      server:   process.env.KS_HOST,
      port:     Number(process.env.KS_PORT || 1433),
      database: process.env.KS_DATABASE,
      user:     process.env.KS_USER,
      password: process.env.KS_PASSWORD,
      options:  { encrypt: false, trustServerCertificate: true },
      pool:     { max: 4, min: 0, idleTimeoutMillis: 30000 },
      connectionTimeout: 15000,
      requestTimeout:    20000,
    }).catch(err => {
      poolPromesa = null          // que el próximo intento vuelva a conectar
      throw err
    })
  }
  return poolPromesa
}

/**
 * Cada OUTER APPLY lleva ORDER BY a propósito: un TOP 1 sin orden deja que el
 * motor devuelva cualquier fila, así que el cementerio o la bóveda del formato
 * podían cambiar entre dos impresiones del mismo contrato.
 */
const CONSULTA_R13 = `
DECLARE @orden varchar(20) = @p_orden;

WITH det AS (
    SELECT d.orden_servicio, d.servicio, d.fecha, d.observacion, d.tercero,
           s.descripcion AS servicio_desc, s.servicio_categoria,
           t.nombre AS tercero_nombre
    FROM salas_ordenes_detalle d
    JOIN salas_servicios s ON CAST(s.servicio AS varchar(30)) = d.servicio
    LEFT JOIN terceros t ON t.compania = 1 AND CAST(t.tercero AS varchar(30)) = d.tercero
    WHERE d.orden_servicio = @orden
)
SELECT
    CONVERT(varchar(10), o.fecha, 103)                      AS fecha,
    o.orden_servicio                                        AS contrato_no,
    RTRIM(ex.tercero_nombre)                                AS iglesia,
    RTRIM(o.barrio_fallecido)                               AS barrio,
    CASE WHEN ex.servicio  IS NOT NULL THEN 'X' ELSE '' END AS exequias,
    CASE WHEN bov.servicio IS NOT NULL THEN 'X' ELSE '' END AS alquiler_boveda,
    CASE WHEN tap.servicio IS NOT NULL THEN 'X' ELSE '' END AS tapada_costos_inhumacion,
    CONVERT(varchar(10), ex.fecha, 103)                     AS fecha_exequias,
    -- La hora se digita dentro de la observación del servicio Exequias,
    -- antes del guion: "230PM-LVZ087". Se normaliza fuera de SQL.
    LTRIM(RTRIM(CASE WHEN CHARINDEX('-', ex.observacion) > 0
                     THEN LEFT(ex.observacion, CHARINDEX('-', ex.observacion) - 1)
                     ELSE ex.observacion END))              AS hora_exequias_cruda,
    LTRIM(RTRIM(
      LTRIM(RTRIM(o.primer_apellido_fallecido)) + ' ' +
      LTRIM(RTRIM(ISNULL(o.segundo_apellido_fallecido, ''))) + ' ' +
      LTRIM(RTRIM(o.nombres_fallecido))))                   AS nombre_ser_querido,
    CONVERT(varchar(10), o.fecha_nacimiento, 103)           AS fecha_nacimiento,
    CONVERT(varchar(10), o.fecha_fallecimiento, 103)        AS fecha_defuncion,
    CAST(o.edad_fallecimiento AS int)                       AS edad,
    RTRIM(ec.descripcion)                                   AS estado_civil,
    ISNULL(NULLIF(LTRIM(RTRIM(o.casado_con)), ''), '0')     AS nombre_conyuge,
    RTRIM(o.padre_fallecido)                                AS nombre_padre,
    RTRIM(o.madre_fallecido)                                AS nombre_madre,
    RTRIM(cd.descripcion)                                   AS causa_fallecimiento,
    RTRIM(ISNULL(df.tercero_nombre, df.servicio_desc))
        + ISNULL(' / ' + RTRIM(df.observacion), '')         AS cementerio,
    RTRIM(o.direccion_fallecido)                            AS direccion_residencia
FROM salas_ordenes o
LEFT JOIN estados_civiles ec ON ec.estado_civil = o.estado_civil
LEFT JOIN causas_deceso   cd ON cd.causa_deceso = o.causa_deceso
OUTER APPLY (SELECT TOP 1 * FROM det
              WHERE det.servicio = '170'
              ORDER BY det.fecha, det.servicio) ex                        -- Exequias
OUTER APPLY (SELECT TOP 1 * FROM det
              WHERE det.servicio_categoria = 4
                AND det.servicio_desc LIKE '%b_veda%'
                AND det.servicio_desc NOT LIKE '%tapada%'
              ORDER BY det.servicio) bov
OUTER APPLY (SELECT TOP 1 * FROM det
              WHERE det.servicio_categoria = 4
                AND det.servicio_desc LIKE '%tapada%'
              ORDER BY det.servicio) tap
OUTER APPLY (SELECT TOP 1 * FROM det                                      -- Destino final real
              WHERE det.servicio_categoria = 4
                AND det.servicio <> '104'
                AND det.tercero IS NOT NULL
              ORDER BY det.servicio) df
WHERE o.orden_servicio = @orden;`

/**
 * "230PM" / "2:30PM" / "0430 pm" → "2:30 PM".
 * Devuelve el texto original si no se reconoce: es preferible imprimir lo que
 * digitaron a dejar el campo en blanco.
 */
function normalizarHora(cruda) {
  const texto = String(cruda ?? '').trim()
  if (!texto) return ''

  const m = texto.toUpperCase().match(/^(\d{1,2})[:\s.]?(\d{2})?\s*(AM|PM|A\.M\.|P\.M\.)?$/)
  if (!m) return texto

  let [, h, min, sufijo] = m
  const hora = parseInt(h, 10)
  if (Number.isNaN(hora) || hora > 23) return texto

  // Sin AM/PM: en el ERP las exequias de la tarde se digitan sin sufijo.
  const pm = sufijo ? sufijo.startsWith('P') : hora >= 12
  const h12 = hora % 12 === 0 ? 12 : hora % 12
  return `${h12}:${min || '00'} ${pm ? 'PM' : 'AM'}`
}

/**
 * Datos del formato R-13 para un contrato. Devuelve null si el ERP no conoce
 * ese número, para que quien llame distinga "no existe" de "falló la consulta".
 */
async function formatoR13(ordenServicio) {
  const orden = String(ordenServicio ?? '').trim()
  if (!orden) return null

  const pool = await obtenerPool()
  const r = await pool.request()
    .input('p_orden', driver().VarChar(20), orden)
    .query(CONSULTA_R13)

  const fila = r.recordset[0]
  if (!fila) return null

  const { hora_exequias_cruda, ...resto } = fila
  return {
    ...resto,
    // Sin segundo apellido quedan dos espacios en medio del nombre.
    nombre_ser_querido: String(resto.nombre_ser_querido ?? '').replace(/\s+/g, ' ').trim(),
    hora_exequias: normalizarHora(hora_exequias_cruda),
    hora_exequias_cruda,
  }
}

/**
 * ═══ R-34 · Contratación de servicios ═══════════════════════════════════
 *
 * Los servicios de la orden. Salen TODOS: a cualquiera se le puede emitir un
 * R-34, porque la lista curada siempre terminaba dejando algo afuera.
 *
 * Lo que la lista decide ahora es solo qué casilla marca el formato impreso.
 * No sirve ninguna bandera del ERP para eso: en el contrato 42322,
 * requiere_tercero='S' deja fuera dos de los que operaciones espera, y "tiene
 * NIT asignado" mete dos que no van. Los servicios que no están en la lista
 * caen en la casilla "Otro", que lleva al lado la línea para escribir de qué
 * se trata, y vienen marcados con en_formato = false para que la pantalla los
 * muestre aparte y no ahogue a los cinco o seis de siempre.
 *
 * El 340 "Traslado local del cuerpo" también entra, por pedido de
 * operaciones. Ojo: solo el 17% de sus líneas trae proveedor, así que en la
 * mayoría de los contratos va a aparecer sin tercero y habrá que escribirlo a
 * mano o dejarlo quieto. Y cuando el traslado lo hace un asistente externo,
 * ese ya recibe la orden de servicio del F-01: son dos documentos distintos
 * para dos arreglos distintos, pero conviene saberlo.
 */
const GRUPOS_R34 = `
    SELECT 'CORO', v FROM (VALUES ('120'),('132'),('133'),('134'),('300'),('137'),('138'),('139'),('141')) x(v)
    UNION ALL SELECT 'CARROZA', v FROM (VALUES ('60'),('P60'),('136'),('198')) x(v)
    UNION ALL SELECT 'TRANSPORTE_ACOMPANANTES', v FROM (VALUES
        ('331'),('329'),('332'),('325'),('324'),('316'),('333'),('315'),('527'),('526'),('360'),
        ('321'),('323'),('313'),('318'),('319'),('320'),('322'),('365'),('377')) x(v)
    UNION ALL SELECT 'RAMOS', v FROM (VALUES ('15'),('12'),('13'),('10'),('5'),('524')) x(v)
    UNION ALL SELECT 'TRANSPORTE_FLORES', v FROM (VALUES ('317')) x(v)
    -- Equipos de velación. El 326 "Equipo velacion Olivos-propio" no entra:
    -- es propio y no hay a quién contratarle.
    UNION ALL SELECT 'EQ_VELACION', v FROM (VALUES ('165'),('350')) x(v)
    UNION ALL SELECT 'EQ_VELACION_NOVENARIO', v FROM (VALUES ('166')) x(v)
    UNION ALL SELECT 'EQ_NOVENARIO', v FROM (VALUES ('155')) x(v)
    UNION ALL SELECT 'EQ_ULTIMA_NOCHE', v FROM (VALUES ('160'),('161')) x(v)
    -- Los traslados van en la casilla "Otro", que lleva una línea al lado para
    -- escribir de qué se trata: así no se confunden con la carroza, y el
    -- formato distingue el traslado local del contratado.
    UNION ALL SELECT 'OTRO', v FROM (VALUES ('147'),('340')) x(v)`

const CONSULTA_R34_ITEMS = `
DECLARE @orden varchar(20) = @p_orden;

WITH grupos (grupo, servicio) AS (${GRUPOS_R34})
SELECT ISNULL(g.grupo, 'OTRO') AS grupo,
       CASE WHEN g.grupo IS NULL THEN 0 ELSE 1 END AS en_formato,
       d.orden_servicio,
       d.contador         AS item,
       d.servicio         AS codigo,
       RTRIM(ISNULL(s.descripcion, 'Servicio ' + d.servicio)) AS servicio,
       RTRIM(c.descripcion)   AS categoria,
       d.tercero          AS nit_proveedor,
       RTRIM(t.nombre)    AS proveedor,
       RTRIM(ISNULL(t.email, ''))   AS proveedor_email,
       RTRIM(ISNULL(t.celular, '')) AS proveedor_celular,
       LTRIM(RTRIM(ISNULL(d.observacion, ''))) AS observacion,
       d.cantidad, d.costo, d.valor_convenio, d.valor_excedente,
       CASE WHEN s.requiere_tercero = 'S' AND d.tercero IS NULL THEN 'FALTA PROVEEDOR' END AS alerta_proveedor,
       CASE WHEN s.requiere_costo   = 'S' AND ISNULL(d.costo, 0) = 0 THEN 'FALTA COSTO' END AS alerta_costo
FROM salas_ordenes_detalle d
LEFT JOIN grupos g                     ON g.servicio = d.servicio
LEFT JOIN salas_servicios s            ON CAST(s.servicio AS varchar(30)) = d.servicio
LEFT JOIN salas_servicios_categorias c ON c.servicio_categoria = s.servicio_categoria
LEFT JOIN terceros t                   ON t.compania = 1 AND CAST(t.tercero AS varchar(30)) = d.tercero
WHERE d.orden_servicio = @orden
-- Primero los que tienen casilla propia, que son los que se contratan todos
-- los días; detrás el resto de la orden, en el orden en que el ERP la armó.
ORDER BY CASE WHEN g.grupo IS NULL THEN 1 ELSE 0 END, g.grupo, d.contador;`

/**
 * Lo que el formato necesita de la orden y no está en la línea del servicio.
 *
 * El "contratante" del R-34 es el cotizante del ERP: comprobado contra el
 * formato del contrato 42303, donde la hoja dice "JAIRO ALIRIO YAÑEZ" y el
 * cotizante es "JAIRO ALIRIO YAÑEZ ROZO".
 *
 * La parroquia y el cementerio salen del detalle, con el mismo criterio que el
 * R-13: TOP 1 con ORDER BY, porque sin orden el motor devuelve cualquier fila
 * y el dato podía cambiar entre dos consultas del mismo contrato.
 */
const CONSULTA_R34_CABECERA = `
DECLARE @orden varchar(20) = @p_orden;

SELECT o.orden_servicio,
       CONVERT(varchar(10), o.fecha, 103) AS fecha,
       LTRIM(RTRIM(
         LTRIM(RTRIM(o.primer_apellido_fallecido)) + ' ' +
         LTRIM(RTRIM(ISNULL(o.segundo_apellido_fallecido, ''))) + ' ' +
         LTRIM(RTRIM(o.nombres_fallecido))))      AS ser_querido,
       LTRIM(RTRIM(
         LTRIM(RTRIM(ISNULL(o.nombres_cotizante, ''))) + ' ' +
         LTRIM(RTRIM(ISNULL(o.primer_apellido_cotizante, ''))) + ' ' +
         LTRIM(RTRIM(ISNULL(o.segundo_apellido_cotizante, ''))))) AS contratante,
       LTRIM(RTRIM(COALESCE(NULLIF(RTRIM(o.telefonos_cotizante), ''),
                            NULLIF(RTRIM(o.telefono_servicio), ''),
                            NULLIF(RTRIM(o.telefonos_reclama), ''), ''))) AS telefono_cliente,
       RTRIM(ISNULL(o.direccion_fallecido, '')) AS direccion_fallecido,
       RTRIM(ISNULL(o.barrio_fallecido, ''))    AS barrio,
       RTRIM(ex.tercero_nombre)                 AS lugar_exequias,
       CONVERT(varchar(10), ex.fecha, 103)      AS fecha_exequias,
       LTRIM(RTRIM(CASE WHEN CHARINDEX('-', ex.observacion) > 0
                        THEN LEFT(ex.observacion, CHARINDEX('-', ex.observacion) - 1)
                        ELSE ex.observacion END))  AS hora_exequias_cruda,
       RTRIM(ISNULL(df.tercero_nombre, df.servicio_desc)) AS cementerio
FROM salas_ordenes o
OUTER APPLY (SELECT TOP 1 d.servicio, d.fecha, d.observacion, RTRIM(t.nombre) AS tercero_nombre
               FROM salas_ordenes_detalle d
               LEFT JOIN terceros t ON t.compania = 1 AND CAST(t.tercero AS varchar(30)) = d.tercero
              WHERE d.orden_servicio = o.orden_servicio AND d.servicio = '170'
              ORDER BY d.fecha, d.servicio) ex
OUTER APPLY (SELECT TOP 1 RTRIM(t.nombre) AS tercero_nombre, RTRIM(s.descripcion) AS servicio_desc
               FROM salas_ordenes_detalle d
               JOIN salas_servicios s ON CAST(s.servicio AS varchar(30)) = d.servicio
               LEFT JOIN terceros t ON t.compania = 1 AND CAST(t.tercero AS varchar(30)) = d.tercero
              WHERE d.orden_servicio = o.orden_servicio
                AND s.servicio_categoria = 4 AND d.servicio <> '104' AND d.tercero IS NOT NULL
              ORDER BY d.servicio) df
WHERE o.orden_servicio = @orden;`

/** Cómo se llama cada casilla en el formato impreso. */
const ETIQUETA_GRUPO = {
  CORO:                    'Coro',
  CARROZA:                 'Carroza',
  SALA_HOMENAJE:           'Sala de Homenaje',
  EQ_NOVENARIO:            'Eq. de novenario',
  EQ_ULTIMA_NOCHE:         'Eq. Última noche',
  EQ_VELACION_NOVENARIO:   'Eq. Velación y novenario',
  EQ_VELACION:             'Eq. Velación',
  RAMOS:                   'Arreglo floral',
  TRANSPORTE_ACOMPANANTES: 'Transporte de acompañantes',
  TRANSPORTE_FLORES:       'Transporte de flores',
  OTRO:                    'Otro',
}

/**
 * Cabecera e ítems del R-34 para un contrato. Devuelve null si el ERP no
 * conoce ese número, para distinguir "no existe" de "falló la consulta".
 */
async function itemsR34(ordenServicio) {
  const orden = String(ordenServicio ?? '').trim()
  if (!orden) return null

  const pool = await obtenerPool()
  const d = driver()

  const [cab, det] = await Promise.all([
    pool.request().input('p_orden', d.VarChar(20), orden).query(CONSULTA_R34_CABECERA),
    pool.request().input('p_orden', d.VarChar(20), orden).query(CONSULTA_R34_ITEMS),
  ])

  const c = cab.recordset[0]
  if (!c) return null

  const { hora_exequias_cruda, ...resto } = c
  return {
    cabecera: {
      ...resto,
      // Sin segundo apellido quedan dos espacios en medio del nombre.
      ser_querido: String(resto.ser_querido ?? '').replace(/\s+/g, ' ').trim(),
      contratante: String(resto.contratante ?? '').replace(/\s+/g, ' ').trim(),
      hora_exequias: normalizarHora(hora_exequias_cruda),
    },
    items: det.recordset.map(f => ({
      ...f,
      en_formato: !!f.en_formato,
      grupo_clave: f.grupo,
      grupo_etiqueta: ETIQUETA_GRUPO[f.grupo] || f.grupo,
      observacion: String(f.observacion ?? '').trim(),
    })),
  }
}

/* Lugar del destino final de una orden: los cementerios propios por su nombre
   fijo y si no, el proveedor o el nombre del servicio. Lo usan la licencia de
   inhumación y el resumen de las salas de Prenecesidad; las dos consultas
   exponen el servicio de destino como «df», con las columnas servicio_desc y
   tercero_nombre. Es una sola constante para que las dos digan lo mismo. */
const LUGAR_DESTINO_FINAL = `CASE WHEN df.servicio_desc LIKE '%Olivos%'    THEN 'JARDINES LOS OLIVOS'
               WHEN df.servicio_desc LIKE '%Esperanza%' THEN 'JARDINES LA ESPERANZA'
               WHEN df.servicio_desc LIKE '%Pamplona%'  THEN 'JARDINES DE PAMPLONA'
               ELSE ISNULL(df.tercero_nombre, df.servicio_desc) END`

/**
 * ═══ Licencia de inhumación DANE (forma D631) ═══════════════════════════
 *
 * Todo lo que lleva el formato, buscado por número de contrato. Las casillas
 * que el formato marca con una X salen ya resueltas en número —sexo, manera
 * de muerte, tipo de documento, unidad de la edad— para que la pantalla no
 * tenga que repetir esas reglas.
 *
 * El tipo de documento no está en la orden: se busca en el asegurado del plan
 * o en el tercero, y si no aparece se deduce por la edad. Por eso la pantalla
 * deja corregirlo antes de imprimir, como todo lo demás.
 */
const CONSULTA_LICENCIA = `
DECLARE @orden varchar(20) = @p_orden;

WITH det AS (
    SELECT d.servicio, d.observacion, s.descripcion AS servicio_desc, s.servicio_categoria,
           RTRIM(t.nombre) AS tercero_nombre, d.contador
    FROM salas_ordenes_detalle d
    JOIN salas_servicios s ON CAST(s.servicio AS varchar(30)) = d.servicio
    LEFT JOIN terceros t ON t.compania = 1 AND CAST(t.tercero AS varchar(30)) = d.tercero
    WHERE d.orden_servicio = @orden
),
base AS (
    SELECT o.*,
           DATEDIFF(YEAR, o.fecha_nacimiento, o.fecha_fallecimiento)
             - CASE WHEN DATEADD(YEAR, DATEDIFF(YEAR, o.fecha_nacimiento, o.fecha_fallecimiento), o.fecha_nacimiento)
                         > o.fecha_fallecimiento THEN 1 ELSE 0 END AS anos_cumplidos,
           DATEDIFF(MONTH, o.fecha_nacimiento, o.fecha_fallecimiento)
             - CASE WHEN DATEADD(MONTH, DATEDIFF(MONTH, o.fecha_nacimiento, o.fecha_fallecimiento), o.fecha_nacimiento)
                         > o.fecha_fallecimiento THEN 1 ELSE 0 END AS meses_cumplidos,
           DATEDIFF(DAY,  o.fecha_nacimiento, o.fecha_fallecimiento) AS dias,
           DATEDIFF(HOUR, o.fecha_nacimiento, o.fecha_fallecimiento) AS horas
    FROM salas_ordenes o WHERE o.orden_servicio = @orden
)
SELECT
    YEAR(b.fecha) AS exp_anio,
    RIGHT('0' + CAST(MONTH(b.fecha) AS varchar), 2) AS exp_mes,
    RIGHT('0' + CAST(DAY(b.fecha)   AS varchar), 2) AS exp_dia,
    UPPER(mcc.departamento) AS departamento,
    UPPER(mcc.descripcion)  AS municipio,
    'SERFUNORTE LOS OLIVOS' AS solicitante,
    'NIT: ' + cia.nit       AS solicitante_nit,
    UPPER(LTRIM(RTRIM(b.primer_apellido_fallecido)))             AS primer_apellido,
    UPPER(LTRIM(RTRIM(ISNULL(b.segundo_apellido_fallecido,'')))) AS segundo_apellido,
    UPPER(LTRIM(RTRIM(b.nombres_fallecido)))                     AS nombres,
    CASE b.sexo_fallecido WHEN 'M' THEN 1 WHEN 'F' THEN 2 ELSE 3 END AS sexo_casilla,
    CASE b.sexo_fallecido WHEN 'M' THEN 'Masculino' WHEN 'F' THEN 'Femenino' ELSE 'Ignorado' END AS sexo,
    YEAR(b.fecha_fallecimiento) AS fall_anio,
    RIGHT('0' + CAST(MONTH(b.fecha_fallecimiento) AS varchar), 2) AS fall_mes,
    RIGHT('0' + CAST(DAY(b.fecha_fallecimiento)   AS varchar), 2) AS fall_dia,
    CASE WHEN cd.violenta = 'S' THEN 2 WHEN cd.descripcion LIKE '%ESTUDIO%' THEN 3 ELSE 1 END AS manera_muerte_casilla,
    CASE WHEN cd.violenta = 'S' THEN 'Violenta (Med. Leg.)' WHEN cd.descripcion LIKE '%ESTUDIO%' THEN 'En estudio (Medicina Legal)' ELSE 'Natural' END AS manera_muerte,
    b.certificado_defuncion AS certificado_defuncion_no,
    CASE COALESCE(cpa.tipo_identificacion, ter.tipo_identificacion,
                  CASE WHEN b.id_fallecido IS NULL OR b.id_fallecido = 0 THEN NULL
                       WHEN b.anos_cumplidos >= 18 THEN '13'
                       WHEN b.anos_cumplidos >= 7  THEN '12'
                       ELSE '11' END)
         WHEN '12' THEN 1 WHEN '13' THEN 2 WHEN '22' THEN 3 WHEN '41' THEN 4 WHEN '11' THEN 5
         ELSE 9 END AS documento_casilla,
    CAST(CAST(b.id_fallecido AS bigint) AS varchar(20)) AS documento_no,
    CASE WHEN b.dias < 1 THEN 1 WHEN b.meses_cumplidos < 1 THEN 2 WHEN b.anos_cumplidos < 2 THEN 3 ELSE 4 END AS edad_casilla,
    RIGHT('0' + CAST(CASE WHEN b.dias < 1 THEN b.horas WHEN b.meses_cumplidos < 1 THEN b.dias
                          WHEN b.anos_cumplidos < 2 THEN b.meses_cumplidos ELSE b.anos_cumplidos END AS varchar), 2) AS edad_valor,
    CAST(b.edad_fallecimiento AS int) AS edad_registrada_en_orden,
    UPPER(${LUGAR_DESTINO_FINAL})
      + ' / ' +
    CASE b.inhumacion WHEN 'I' THEN 'INHUMACION' WHEN 'C' THEN 'CREMACION' WHEN 'T' THEN 'TRASLADO' ELSE '' END AS permiso_inhumar_en,
    df.servicio_desc  AS servicio_destino_final,
    df.tercero_nombre AS proveedor_destino_final
FROM base b
JOIN companias cia         ON cia.compania = b.compania
LEFT JOIN centro_costos cc ON cc.compania = b.compania AND cc.centro_costo = b.centro_costo
LEFT JOIN municipios mcc   ON mcc.municipio = cc.municipio
LEFT JOIN causas_deceso cd ON cd.causa_deceso = b.causa_deceso
LEFT JOIN terceros ter     ON ter.compania = b.compania AND CAST(ter.tercero AS varchar(30)) = CAST(CAST(b.id_fallecido AS bigint) AS varchar(30))
OUTER APPLY (SELECT TOP 1 a.tipo_identificacion FROM contratos_prevision_asegurados a
             WHERE a.compania = b.compania AND CAST(a.identificacion AS varchar(30)) = CAST(CAST(b.id_fallecido AS bigint) AS varchar(30))) cpa
OUTER APPLY (SELECT TOP 1 * FROM det WHERE det.servicio_categoria = 4 AND det.servicio <> '104'
             ORDER BY CASE WHEN det.tercero_nombre IS NOT NULL THEN 0 ELSE 1 END, det.contador) df;`

/**
 * Datos de la licencia para un contrato. Devuelve null si el ERP no conoce
 * ese número, para distinguir "no existe" de "falló la consulta".
 */
async function licenciaInhumacion(ordenServicio) {
  const orden = String(ordenServicio ?? '').trim()
  if (!orden) return null

  const pool = await obtenerPool()
  const r = await pool.request()
    .input('p_orden', driver().VarChar(20), orden)
    .query(CONSULTA_LICENCIA)

  return r.recordset[0] || null
}

/**
 * Cabecera comercial de la orden de servicio, para mostrarla junto al F-01.
 * Es el contrato tal como está en el ERP: convenio, auxilios, notaría y si ya
 * está sellada. En H360 no se copia nada de esto — allá es donde se corrige.
 *
 * tipo_documento = 50 es "Orden Servicio"; la vista mezcla otros documentos
 * sobre el mismo número.
 */
const CONSULTA_ORDEN = `
  SELECT orden_servicio,
         fecha,
         descripcion_centro_costo   AS sede,
         convenio,
         descripcion_convenio,
         entidad,
         descripcion_entidad,
         descripcion_tipos_servicio AS tipo_servicio,
         inhumacion                 AS destino_final,
         vendedor,
         observaciones,
         notaria_nombre,
         notaria_folio,
         certificado_defuncion,
         valor_auxilio,
         valor_convenio,
         valor_excedente,
         valor_facturado_convenio,
         valor_facturado_excedente,
         termina,
         sellada
    FROM salas_ordenes_view
   WHERE orden_servicio = @p_orden
     AND tipo_documento = 50`

async function ordenServicio(numeroContrato) {
  const orden = String(numeroContrato ?? '').trim()
  if (!orden) return null

  const pool = await obtenerPool()
  const r = await pool.request()
    .input('p_orden', driver().VarChar(20), orden)
    .query(CONSULTA_ORDEN)

  return r.recordset[0] || null
}

/* ── R-56: bandeja y búsqueda para acompañamiento al duelo ────────────────── */

/* El nombre del fallecido como un solo texto («primer apellido, segundo
   apellido, nombres», sin espacios de más). Es UNA constante a propósito: se
   devuelve en CAMPOS_DUELO (lo que se muestra como nombre_ser_querido) y se
   compara en el WHERE de buscarOrdenes (por lo que se busca). Con dos copias,
   cambiar una (otro orden, un segundo nombre) haría que la búsqueda y lo que se
   ve dejaran de coincidir, y nada fallaría.
   Va SIN COLLATE: la colación de la comparación se aplica encima de esta
   expresión, en buscarOrdenes; en el SELECT el nombre sale como está guardado. */
const NOMBRE_SQL = `LTRIM(RTRIM(
           LTRIM(RTRIM(ISNULL(o.primer_apellido_fallecido,''))) + ' ' +
           LTRIM(RTRIM(ISNULL(o.segundo_apellido_fallecido,''))) + ' ' +
           LTRIM(RTRIM(ISNULL(o.nombres_fallecido,'')))))`

/* Las fechas salen formateadas desde SQL a propósito. Un datetime vuelve como
   objeto Date, Express lo serializa en UTC y una fecha pelada se reparsea como
   medianoche UTC: en Bogotá eso es el día anterior. Texto desde el origen
   evita toda la aritmética de zonas. */
const CAMPOS_DUELO = `
         o.orden_servicio,
         CONVERT(varchar(10), o.fecha, 23)                  AS fecha_orden,
         CONVERT(varchar(10), o.fecha_fallecimiento, 23)    AS fecha_fallecimiento,
         ${NOMBRE_SQL}                                       AS nombre_ser_querido,
         CAST(o.edad_fallecimiento AS int)                  AS edad,
         LTRIM(RTRIM(ISNULL(o.telefono_fallecido,'')))      AS telefono,
         LTRIM(RTRIM(ISNULL(o.direccion_fallecido,'')))     AS direccion,
         LTRIM(RTRIM(ISNULL(o.barrio_fallecido,'')))        AS barrio,
         LTRIM(RTRIM(ISNULL(o.descripcion_municipio_fallecido,''))) AS municipio,
         LTRIM(RTRIM(ISNULL(o.descripcion_convenio,'')))    AS convenio,
         LTRIM(RTRIM(ISNULL(o.descripcion_entidad,'')))     AS entidad,
         LTRIM(RTRIM(ISNULL(o.descripcion_centro_costo,''))) AS sede,
         LTRIM(RTRIM(ISNULL(o.descripcion_tipos_servicio,''))) AS tipo_servicio`

/* Colación de la búsqueda por nombre.
   La columna y el servidor usan SQL_Latin1_General_CP1_CI_AS: ignora
   mayúsculas pero DISTINGUE tildes, y los datos están guardados sin tildes
   pero con Ñ. Así, 'rodriguez' encontraba 2130 órdenes y 'rodríguez' ninguna:
   la psicóloga tenía que escribir el nombre exactamente como está almacenado.

   Se usa SQL_Latin1_General_CP1_CI_AI: la misma familia que la del servidor,
   cambiando solo AS por AI, que es la desviación mínima. NO se cambia por
   Modern_Spanish_CI_AI aunque parezca la «correcta» para un ERP colombiano:
   esa trata la Ñ como una letra distinta de la N, y 'munoz' dejaría de
   encontrar a MUÑOZ (medido contra el ERP real: 0 resultados, contra 262 con
   esta). Tampoco se quitan las tildes en JavaScript con normalize('NFD'): con
   la colación AI es redundante, y sin ella convertiría la Ñ en N y 'muñoz'
   dejaría de encontrar los MUÑOZ almacenados. El término viaja tal cual. */
const COLACION_NOMBRE = 'SQL_Latin1_General_CP1_CI_AI'

/* Carácter de escape de LIKE, declarado en el SQL con ESCAPE. Si lo cambias,
   cambia también la clase de caracteres de escaparLike. */
const ESCAPE_LIKE = '\\'

/* El término va atado (no hay inyección), pero dentro de un patrón de LIKE los
   caracteres %, _ y [ siguen siendo comodines: «%» devolvía el tope de 200 en
   vez de nada. Se escapan esos tres y el propio carácter de escape (si no, un
   término que terminara en \ escaparía el % de cierre y buscaría un % literal). */
const escaparLike = texto => texto.replace(/[\\%_[]/g, coincidencia => ESCAPE_LIKE + coincidencia)

const FECHA_ISO = /^\d{4}-\d{2}-\d{2}$/

/* Cuánto de un valor recibido se repite en un mensaje de error. Basta para
   depurar («4/11/2026», «2026-11-04T00:00:00») y acota el mensaje, que va al log
   y al cuerpo de la respuesta 400: el valor puede tener miles de caracteres. */
const MAX_ECO_VALOR = 40

/* El valor, acotado, para citarlo en un mensaje. Un texto se cita entre comillas
   con JSON.stringify (que escapa saltos de línea y comillas); lo demás se cita
   con String(), como siempre. Si se recortó, lo dice y da el largo original. */
function eco(valor) {
  const completo = String(valor)
  const recortado = completo.length > MAX_ECO_VALOR
  const mostrado = recortado ? completo.slice(0, MAX_ECO_VALOR) : completo
  const citado = typeof valor === 'string' ? JSON.stringify(mostrado) : mostrado
  return recortado ? `${citado}… (recortado: llegó con ${completo.length} caracteres)` : citado
}

/* Una fecha malformada se lanza con un mensaje claro que nombra el campo y
   muestra el comienzo de lo que llegó (ver eco: no lo repite entero); no se
   devuelve vacío, porque vacío lo esconde. Esto valida la FORMA; que el valor
   quepa en el VarChar lo valida parametrosDe, por donde pasa toda fecha.
   «funcion» es la que se nombra en el mensaje, para que el log diga cuál de las
   dos falló. */
function exigirFechaIso(valor, nombre, funcion) {
  if (typeof valor === 'string' && FECHA_ISO.test(valor)) return
  throw malUso(`${funcion}: "${nombre}" debe ser una fecha en formato YYYY-MM-DD (por ejemplo 2026-11-04); llegó ${eco(valor)}`)
}

/* Tamaños declarados de los VarChar que se atan en las búsquedas. Cada uno se
   declara aquí una sola vez: parametrosDe usa el mismo número para validar y
   para decirle al driver el tipo, así que no pueden divergir. */
const MAX_FECHA = 10          // 'YYYY-MM-DD'
const MAX_CONTRATO = 20       // orden_servicio

/* Tamaño declarado de p_nombre (VarChar). Es el tope del PATRÓN que se ata, no
   del texto que escribió la persona: ver la medición en buscarOrdenes. */
const MAX_PATRON_NOMBRE = 200

/* Parámetros de texto de una consulta de búsqueda, atados a un VarChar(n).
   Un valor más largo que n revienta en el driver con un error de TDS ("Data
   type 0xA7 has an invalid data length or metadata length") que no dice qué
   campo falló ni qué hacer, y desde la API es un 500. Para que eso no pueda
   pasar con ningún parámetro, estas consultas NO llaman a .input() por su
   cuenta: cada valor entra por texto() o fecha(), que lo miden contra el mismo
   n con que se declara el tipo, y todos se atan juntos con atarA(). Un
   parámetro nuevo hereda la validación por el solo hecho de agregarse así; no
   hay una segunda lista que recordar. length cuenta unidades UTF-16; con la
   página de códigos del ERP (CP1252, un byte por carácter) no subestima bytes.

   «funcion» es la que se nombra en los mensajes. Si algo no cabe, lanza malUso
   (400) y no se ata nada: no se trunca, porque truncar cambiaría la búsqueda
   que la persona pidió sin avisarle. */
function parametrosDe(funcion) {
  const atados = []

  /* param: nombre del parámetro SQL; campo: cómo lo conoce quien llama (sale en
     el mensaje); max: el n del VarChar. «exceso» (opcional) arma un mensaje a
     medida a partir del largo que llegó, para cuando el genérico no explica el
     tope (como el del nombre, que se mide sobre el patrón escapado). El mensaje
     genérico dice cuánto llegó pero no repite el valor: puede ser enorme. */
  function texto(param, campo, max, valor, exceso) {
    const t = String(valor)
    if (t.length > max)
      throw malUso(exceso ? exceso(t.length)
        : `${funcion}: "${campo}" es demasiado largo: admite como máximo ${max} caracteres y llegó con ${t.length}`)
    atados.push({ param, max, valor: t })
  }

  return {
    texto,
    fecha(param, campo, valor) {
      exigirFechaIso(valor, campo, funcion)
      texto(param, campo, MAX_FECHA, valor)
    },
    atarA(peticion) {
      const d = driver()
      return atados.reduce((r, a) => r.input(a.param, d.VarChar(a.max), a.valor), peticion)
    },
  }
}

/**
 * Órdenes creadas entre dos fechas. El defecto del módulo es ayer y hoy, que
 * es como las psicólogas trabajan hoy sobre el ERP.
 *
 * Las dos fechas deben ser texto YYYY-MM-DD; si no, lanza un Error con status
 * 400 (antes de pedir la conexión, para que el problema real no quede tapado
 * por otro).
 */
async function ordenesDelRango(desde, hasta) {
  const p = parametrosDe('ordenesDelRango')
  p.fecha('p_desde', 'desde', desde)
  p.fecha('p_hasta', 'hasta', hasta)
  const pool = await obtenerPool()
  const r = await p.atarA(pool.request()).query(`
      SELECT ${CAMPOS_DUELO}
        FROM salas_ordenes_view o
       WHERE o.tipo_documento = 50
         AND CONVERT(varchar(10), o.fecha, 23) BETWEEN @p_desde AND @p_hasta
       ORDER BY o.fecha DESC, o.orden_servicio DESC`)
  return r.recordset
}

/**
 * Tope de filas de buscarOrdenes: el TOP de su consulta. El ERP corta ahí sin
 * decir nada, y el controlador del R-56 lo necesita para avisar «mostrando las
 * primeras N» (deduce el corte cuando llegan tantas filas como el tope). Por eso
 * está exportado con nombre: es el único lugar donde vive el número, la consulta
 * lo usa y una prueba lo compara con el del controlador, en lugar de leer este
 * archivo como texto. Es una constante, nunca un valor que llegue de fuera: se
 * interpola en el SQL sin atarse.
 */
const TOPE_BUSQUEDA = 200

/**
 * Búsqueda por los tres criterios del R-56: contrato, nombre del ser querido o
 * fecha de fallecimiento. Se combinan si llegan varios.
 *
 * Sin criterios devuelve vacío y no consulta: un SELECT sin WHERE sobre una
 * tabla de producción de otro sistema no es algo que se dispare por descuido.
 *
 * Las fechas, si vienen, deben ser texto YYYY-MM-DD (se recortan los espacios
 * alrededor, como siempre), el contrato debe caber en VarChar(20) y el nombre
 * en el patrón de VarChar(200). Si no, lanza un Error con status 400 y mensaje
 * en español, antes de pedir la conexión y sin consultar. No se trunca nada en
 * silencio: truncar cambiaría la búsqueda que la persona pidió sin avisarle.
 *
 * Todo valor que se ata entra por parametrosDe: no se agrega un parámetro
 * llamando a .input() directo.
 */
async function buscarOrdenes({ contrato, nombre, fechaDesde, fechaHasta } = {}) {
  const cond = []
  const p = parametrosDe('buscarOrdenes')

  const numero = String(contrato ?? '').trim()
  if (numero) {
    cond.push('o.orden_servicio = @p_contrato')
    p.texto('p_contrato', 'contrato', MAX_CONTRATO, numero)
  }
  if (String(nombre ?? '').trim()) {
    // Se compara la misma expresión que se muestra (NOMBRE_SQL); el COLLATE va
    // encima, solo aquí, y en los dos lados del LIKE.
    cond.push(`${NOMBRE_SQL} COLLATE ${COLACION_NOMBRE}
        LIKE @p_nombre COLLATE ${COLACION_NOMBRE} ESCAPE '${ESCAPE_LIKE}'`)
    // Que 'rodriguez' encuentre RODRÍGUEZ y 'munoz' encuentre MUÑOZ lo resuelve
    // la colación (ver COLACION_NOMBRE); aquí el término solo se limpia y se
    // escapa, sin quitarle tildes ni Ñ.
    const limpio = String(nombre).trim().toUpperCase().replace(/\s+/g, ' ')
    const patron = `%${escaparLike(limpio)}%`
    /* El largo se mide DESPUÉS de limpiar y escapar, sobre el patrón completo
       (los dos % de los extremos incluidos), porque es exactamente el valor que
       se ata a un VarChar(200). Medir el texto crudo no garantiza nada: escapar
       lo alarga hasta el doble (cada %, _, [ y \ pasa a ser dos caracteres), y
       toUpperCase también ('ß' pasa a 'SS'). Con la medida cruda, 150 símbolos %
       parecerían caber y al escapar serían 302. Medir lo que se ata es la única
       forma de que nunca exceda. */
    p.texto('p_nombre', 'nombre', MAX_PATRON_NOMBRE, patron, largo =>
      `buscarOrdenes: el nombre es demasiado largo: el patrón de búsqueda admite como máximo ${MAX_PATRON_NOMBRE} caracteres (cada %, _, [ y \\ del nombre cuenta doble porque se escapa, y se suman 2 de los extremos) y este llega a ${largo}`)
  }
  const desde = String(fechaDesde ?? '').trim()
  if (desde) {
    cond.push('CONVERT(varchar(10), o.fecha_fallecimiento, 23) >= @p_f_desde')
    p.fecha('p_f_desde', 'fechaDesde', desde)
  }
  const hasta = String(fechaHasta ?? '').trim()
  if (hasta) {
    cond.push('CONVERT(varchar(10), o.fecha_fallecimiento, 23) <= @p_f_hasta')
    p.fecha('p_f_hasta', 'fechaHasta', hasta)
  }

  if (!cond.length) return []

  const pool = await obtenerPool()
  const r = await p.atarA(pool.request()).query(`
    SELECT TOP ${TOPE_BUSQUEDA} ${CAMPOS_DUELO}
      FROM salas_ordenes_view o
     WHERE o.tipo_documento = 50
       AND ${cond.join(' AND ')}
     ORDER BY o.fecha DESC`)
  return r.recordset
}

/* ── Salas de velación de Prenecesidad (GenFlow): resumen del servicio ────── */

/* Tope de contratos de resumenServicios: el LIMIT de la lista de homenajes en
   curso de sv (homenajesSala.repo.listarEnCurso). Es una constante, nunca un
   valor que llegue de fuera. */
const TOPE_RESUMEN = 200

const DESTINO_FINAL = { I: 'Inhumación', C: 'Cremación', T: 'Traslado' }

function textoONull(valor) {
  const t = String(valor ?? '').trim()
  return t || null
}

/* Los contratos que vale la pena preguntar: sin espacios, sin vacíos, sin
   repetidos y que quepan en el VarChar(20) de orden_servicio. Uno más largo no
   puede ser una orden del ERP: se descarta para que no tumbe la lectura de los
   demás (parametrosDe lanzaría por él). */
function contratosValidos(contratos) {
  const vistos = new Set()
  for (const c of contratos ?? []) {
    const t = String(c ?? '').trim()
    if (t && t.length <= MAX_CONTRATO) vistos.add(t)
  }
  return [...vistos]
}

/* Quiénes de la orden (spec 2026-12-24), con la primera fila del contrato en
   salas_ordenes, como el R-34:
   - el contratante es el TITULAR: el tercero de salas_ordenes.id_titular, con su
     nombre y sus teléfonos de terceros. Es el mismo JOIN de la orden de parque,
     que sale de la consulta que pasó el usuario. Los teléfonos salen crudos, como
     en la orden de parque, y se recortan en armarResumen;
   - el solicitante es el bloque SOLICITANTE de la orden en KaringSoft: los campos
     *_cotizante, con las mismas expresiones de la cabecera del R-34.
   Lo piden la ficha del prospecto y la pantalla de salas, también al atender. Sin
   la opción la consulta no lee ninguno de los dos. */
const PERSONAS_COLUMNAS = `,
       pe.contratante, pe.contratante_telefono, pe.solicitante, pe.solicitante_telefono`
const PERSONAS_APPLY = `
  OUTER APPLY (SELECT TOP 1
                 RTRIM(ti.nombre) AS contratante,
                 ti.telefonos AS contratante_telefono,
                 LTRIM(RTRIM(
                   LTRIM(RTRIM(ISNULL(so.nombres_cotizante, ''))) + ' ' +
                   LTRIM(RTRIM(ISNULL(so.primer_apellido_cotizante, ''))) + ' ' +
                   LTRIM(RTRIM(ISNULL(so.segundo_apellido_cotizante, ''))))) AS solicitante,
                 LTRIM(RTRIM(COALESCE(NULLIF(RTRIM(so.telefonos_cotizante), ''),
                                      NULLIF(RTRIM(so.telefono_servicio), ''),
                                      NULLIF(RTRIM(so.telefonos_reclama), ''), ''))) AS solicitante_telefono
                 FROM salas_ordenes so
                 LEFT JOIN terceros ti ON ti.compania = so.compania AND ti.tercero = so.id_titular
                WHERE so.orden_servicio = o.orden_servicio) pe`

/* La orden (tipo_documento 50) de cada contrato, con su primera exequia (el
   servicio 170, como en el R-34) y el servicio de destino final elegido como
   en la licencia de inhumación. Las fechas salen como texto: un Date se
   serializaría en UTC y en Bogotá caería el día anterior. */
function consultaResumen(parametros, conPersonas = false) {
  return `
SELECT o.orden_servicio,
       RTRIM(o.descripcion_tipos_servicio)       AS tipo_servicio,
       RTRIM(o.descripcion_convenio)             AS convenio,
       o.inhumacion                              AS destino_codigo,
       o.observaciones                           AS observaciones,
       ${NOMBRE_SQL} AS ser_querido,
       ex.tercero_nombre                         AS exequia_lugar,
       CONVERT(varchar(10), ex.fecha, 23)        AS exequia_fecha,
       LTRIM(RTRIM(CASE WHEN CHARINDEX('-', ex.observacion) > 0
                        THEN LEFT(ex.observacion, CHARINDEX('-', ex.observacion) - 1)
                        ELSE ex.observacion END)) AS exequia_hora_cruda,
       RTRIM(${LUGAR_DESTINO_FINAL}) AS destino_lugar${conPersonas ? PERSONAS_COLUMNAS : ''}
  FROM salas_ordenes_view o
  OUTER APPLY (SELECT TOP 1 d.fecha, d.observacion, RTRIM(t.nombre) AS tercero_nombre
                 FROM salas_ordenes_detalle d
                 LEFT JOIN terceros t ON t.compania = 1 AND CAST(t.tercero AS varchar(30)) = d.tercero
                WHERE d.orden_servicio = o.orden_servicio AND d.servicio = '170'
                ORDER BY d.fecha, d.contador) ex
  OUTER APPLY (SELECT TOP 1 s.descripcion AS servicio_desc, RTRIM(t.nombre) AS tercero_nombre
                 FROM salas_ordenes_detalle d
                 JOIN salas_servicios s ON CAST(s.servicio AS varchar(30)) = d.servicio
                 LEFT JOIN terceros t ON t.compania = 1 AND CAST(t.tercero AS varchar(30)) = d.tercero
                WHERE d.orden_servicio = o.orden_servicio
                  AND s.servicio_categoria = 4 AND d.servicio <> '104'
                ORDER BY CASE WHEN t.nombre IS NOT NULL THEN 0 ELSE 1 END, d.contador) df${conPersonas ? PERSONAS_APPLY : ''}
 WHERE o.tipo_documento = 50
   AND o.orden_servicio IN (${parametros})`
}

/* Una persona de la orden como { nombre, telefono }: recortados y el nombre con
   los espacios repetidos reducidos a uno (sin segundo apellido quedan dos en
   medio); null si los dos quedan vacíos. */
function personaDe(nombre, telefono) {
  const n = textoONull(String(nombre ?? '').replace(/\s+/g, ' '))
  const t = textoONull(telefono)
  return n || t ? { nombre: n, telefono: t } : null
}

function armarResumen(fila, conPersonas = false) {
  const codigo = textoONull(fila.destino_codigo)
  const tipo = codigo ? (DESTINO_FINAL[codigo] || codigo) : null
  const lugar = textoONull(fila.destino_lugar)
  const exequia = {
    fecha: textoONull(fila.exequia_fecha),
    hora:  normalizarHora(fila.exequia_hora_cruda),
    lugar: textoONull(fila.exequia_lugar),
  }
  const resumen = {
    tipo_servicio: textoONull(fila.tipo_servicio),
    convenio:      textoONull(fila.convenio),
    destino_final: tipo || lugar ? { tipo, lugar } : null,
    observaciones: textoONull(fila.observaciones),
    exequia:       exequia.fecha || exequia.hora || exequia.lugar ? exequia : null,
    // Sin segundo apellido quedan dos espacios en medio del nombre.
    ser_querido:   textoONull(String(fila.ser_querido ?? '').replace(/\s+/g, ' ')),
  }
  if (conPersonas) {
    resumen.contratante = personaDe(fila.contratante, fila.contratante_telefono)
    resumen.solicitante = personaDe(fila.solicitante, fila.solicitante_telefono)
  }
  return resumen
}

/**
 * Resumen de la orden de servicio de cada contrato, para las tarjetas de las
 * salas de velación de Prenecesidad: tipo de servicio, convenio, destino final,
 * observaciones y la exequia que registró el ERP. Una sola consulta para todos.
 *
 * Devuelve un objeto con el contrato (sin espacios) como clave; un contrato
 * que el ERP no conoce no aparece. Sin contratos válidos devuelve {} sin pedir
 * la conexión. Con más de TOPE_RESUMEN lanza malUso (400) antes de conectar.
 *
 * Cada orden trae ser_querido: el nombre del fallecido con la misma expresión
 * de la pantalla de duelo (NOMBRE_SQL), o null (spec 2026-12-09).
 *
 * Con { conPersonas: true } (ficha del prospecto y salas) cada orden trae además
 * contratante (el titular) y solicitante (el bloque SOLICITANTE), cada uno
 * { nombre, telefono } o null (spec 2026-12-24).
 */
async function resumenServicios(contratos, { conPersonas = false } = {}) {
  const validos = contratosValidos(contratos)
  if (!validos.length) return {}
  if (validos.length > TOPE_RESUMEN)
    throw malUso(`resumenServicios: admite como máximo ${TOPE_RESUMEN} contratos y llegaron ${validos.length}`)

  const p = parametrosDe('resumenServicios')
  validos.forEach((c, i) => p.texto(`p_c${i}`, 'contrato', MAX_CONTRATO, c))
  const pool = await obtenerPool()
  const r = await p.atarA(pool.request())
    .query(consultaResumen(validos.map((_, i) => `@p_c${i}`).join(', '), conPersonas))

  const resumen = {}
  for (const fila of r.recordset) {
    const contrato = String(fila.orden_servicio ?? '').trim()
    if (!contrato || resumen[contrato]) continue      // dos filas del mismo contrato: vale la primera
    resumen[contrato] = armarResumen(fila, conPersonas)
  }
  return resumen
}

/* ── Orden de parque del cliente de GenFlow (spec 2026-12-16) ──────────────── */

/* Las órdenes de parque viven en salas_ordenes con tipo = 1 y su número lleva
   cero adelante ('024132'); '24132', sin el cero, es otra orden, de salas
   (tipo = 0). Por eso el número se compara tal cual: no se agrega ni se quita
   el cero.

   Una sola petición con cinco consultas sobre el mismo @p_orden; se leen los
   recordsets en este orden: encabezado, lote o bóveda, exhumaciones, cremación
   y responsables. Los JOIN y los WHERE son los de la consulta que pasó el
   usuario. Las exhumaciones siguen además los lotes hallados por la cédula
   del fallecido, igual que el lote o bóveda, y traen su vínculo (spec
   2026-12-22). Solo se leen los datos útiles para vender: ni la causa del deceso,
   ni el certificado, ni padre, madre, estado civil, escolaridad, profesión u
   ocupación, ni los servicios ni las operaciones de la orden. Cada lista trae
   como máximo TOPE_PARQUE filas. */
const TOPE_PARQUE = 20

const CONSULTA_PARQUE = `
  SELECT TOP 1
         CONVERT(varchar(10), o.fecha, 23)               AS fecha,
         cc.descripcion                                  AS sede,
         ts.descripcion                                  AS tipo_servicio,
         pe.descripcion                                  AS entidad,
         pcv.descripcion                                 AS convenio,
         RTRIM(tt.nombre)                                AS titular_nombre,
         tt.telefonos                                    AS titular_telefono,
         pa.descripcion                                  AS parentesco,
         LTRIM(RTRIM(
           LTRIM(RTRIM(ISNULL(o.nombres_fallecido,''))) + ' ' +
           LTRIM(RTRIM(ISNULL(o.primer_apellido_fallecido,''))) + ' ' +
           LTRIM(RTRIM(ISNULL(o.segundo_apellido_fallecido,'')))))  AS ser_querido,
         CONVERT(varchar(10), o.fecha_fallecimiento, 23) AS fecha_fallecimiento,
         pdf.descripcion                                 AS destino_final,
         o.inhumacion                                    AS inhumacion,
         o.ubicacion                                     AS ubicacion,
         o.contrato                                      AS contrato,
         o.nombres_propietario                           AS propietario,
         RTRIM(tv.nombre)                                AS vendedor
    FROM salas_ordenes o
    LEFT JOIN centro_costos cc            ON cc.compania = o.compania AND cc.centro_costo = o.centro_costo
    LEFT JOIN tipos_servicio ts           ON ts.tipo_servicio = o.tipo_servicio
    LEFT JOIN parque_entidades pe         ON pe.entidad = o.entidad
    LEFT JOIN parque_convenios pcv        ON pcv.convenio = o.convenio
    LEFT JOIN terceros tt                 ON tt.compania = o.compania AND tt.tercero = o.id_titular
    LEFT JOIN terceros tv                 ON tv.compania = o.compania AND tv.tercero = o.vendedor
    LEFT JOIN parentescos pa              ON pa.parentesco = o.parentesco
    LEFT JOIN parque_destinos_finales pdf ON pdf.destino_final = o.destino_final
   WHERE o.orden_servicio = @p_orden AND o.tipo = 1
   ORDER BY o.fecha;

  SELECT TOP ${TOPE_PARQUE}
         CASE WHEN l.orden_servicio = @p_orden OR l.orden_servicio_parque = @p_orden
              THEN 'orden' ELSE 'cedula' END             AS vinculo,
         l.ubicacion                                     AS ubicacion,
         l.acomodacion                                   AS acomodacion,
         CONVERT(varchar(10), l.fecha, 23)               AS fecha,
         l.servicio                                      AS servicio,
         CONVERT(varchar(10), l.inicia, 23)              AS inicia,
         CONVERT(varchar(10), l.termina, 23)             AS termina,
         l.nombres_propietario                           AS nombres_propietario,
         l.numero_contrato                               AS numero_contrato,
         l.contrato                                      AS contrato
    FROM lotes_usos l
   WHERE l.orden_servicio = @p_orden OR l.orden_servicio_parque = @p_orden
      OR l.id_fallecido IN (SELECT o.id_fallecido FROM salas_ordenes o
                             WHERE o.orden_servicio = @p_orden AND o.tipo = 1 AND o.id_fallecido > 0)
   ORDER BY l.fecha;

  SELECT TOP ${TOPE_PARQUE}
         CASE WHEN e.orden_servicio_parque = @p_orden
                OR e.activo_uso IN (SELECT l.activo_uso FROM lotes_usos l
                                     WHERE l.orden_servicio = @p_orden OR l.orden_servicio_parque = @p_orden)
              THEN 'orden' ELSE 'cedula' END             AS vinculo,
         CONVERT(varchar(10), e.fecha, 23)               AS fecha,
         e.procedicmiento_seguir AS procedimiento,
         e.observaciones                                 AS observaciones
    FROM lotes_usos_exumaciones e
   WHERE e.orden_servicio_parque = @p_orden
      OR e.activo_uso IN (SELECT l.activo_uso FROM lotes_usos l
                           WHERE l.orden_servicio = @p_orden OR l.orden_servicio_parque = @p_orden
                              OR l.id_fallecido IN (SELECT o.id_fallecido FROM salas_ordenes o
                                                     WHERE o.orden_servicio = @p_orden AND o.tipo = 1 AND o.id_fallecido > 0))
   ORDER BY e.fecha;

  SELECT TOP ${TOPE_PARQUE}
         CONVERT(varchar(10), c.fecha, 23)               AS fecha,
         c.destino_cenizas                               AS destino_cenizas,
         c.nombres_reclama_cenizas                       AS nombres_reclama_cenizas,
         CONVERT(varchar(10), c.fecha_reclama_cenizas, 23) AS fecha_reclama_cenizas
    FROM parque_ordenes_cremacion c
   WHERE c.orden_servicio = @p_orden OR c.orden_servicio_parque = @p_orden
   ORDER BY c.fecha;

  SELECT TOP ${TOPE_PARQUE}
         r.nombres_responsable                           AS nombres_responsable,
         r.telefonos_responsable                         AS telefonos_responsable,
         r.parentesco                                    AS parentesco,
         r.email                                         AS email
    FROM salas_ordenes_responsables r
   WHERE r.orden_servicio = @p_orden
   ORDER BY r.nombres_responsable;`

/* El número que vale la pena preguntar: sin espacios alrededor, sin espacios
   por dentro y que quepa en el VarChar(20) de orden_servicio. */
function numeroParque(numero) {
  const t = String(numero ?? '').trim()
  return t && t.length <= MAX_CONTRATO && !/\s/.test(t) ? t : null
}

function armarOrdenParque(f) {
  const titular = { nombre: textoONull(f.titular_nombre), telefono: textoONull(f.titular_telefono) }
  const serQuerido = {
    nombre: textoONull(f.ser_querido),
    parentesco: textoONull(f.parentesco),
    fecha_fallecimiento: textoONull(f.fecha_fallecimiento),
  }
  const codigo = textoONull(f.inhumacion)
  return {
    fecha: textoONull(f.fecha),
    sede: textoONull(f.sede),
    tipo_servicio: textoONull(f.tipo_servicio),
    entidad: textoONull(f.entidad),
    convenio: textoONull(f.convenio),
    titular: titular.nombre || titular.telefono ? titular : null,
    ser_querido: serQuerido.nombre || serQuerido.parentesco || serQuerido.fecha_fallecimiento ? serQuerido : null,
    // Sin descripción del destino, el código de la orden con el mismo mapa de la tarjeta de salas.
    destino_final: textoONull(f.destino_final) || (codigo ? (DESTINO_FINAL[codigo] || codigo) : null),
    ubicacion: textoONull(f.ubicacion),
    contrato: textoONull(f.contrato),
    propietario: textoONull(f.propietario),
    vendedor: textoONull(f.vendedor),
  }
}

function armarLoteParque(f) {
  return {
    vinculo: f.vinculo === 'cedula' ? 'cedula' : 'orden',
    ubicacion: textoONull(f.ubicacion),
    acomodacion: textoONull(f.acomodacion),
    fecha: textoONull(f.fecha),
    servicio: textoONull(f.servicio),
    inicia: textoONull(f.inicia),
    termina: textoONull(f.termina),
    propietario: textoONull(f.nombres_propietario),
    contrato: textoONull(f.numero_contrato) || textoONull(f.contrato),
  }
}

/**
 * La orden de parque con su lote o bóveda, exhumaciones, cremación y
 * responsables. Devuelve { encontrada: false } si el ERP no la tiene o si el
 * número no sirve (en ese caso, sin pedir la conexión).
 */
async function ordenParque(numero) {
  const orden = numeroParque(numero)
  if (!orden) return { encontrada: false }

  const p = parametrosDe('ordenParque')
  p.texto('p_orden', 'numero', MAX_CONTRATO, orden)
  const pool = await obtenerPool()
  const r = await p.atarA(pool.request()).query(CONSULTA_PARQUE)

  const [cabecera = [], lotes = [], exhumaciones = [], cremaciones = [], responsables = []] = r.recordsets ?? []
  if (!cabecera.length) return { encontrada: false }
  return {
    encontrada: true,
    orden: armarOrdenParque(cabecera[0]),
    lotes: lotes.map(armarLoteParque),
    exhumaciones: exhumaciones.map(f => ({
      vinculo: f.vinculo === 'cedula' ? 'cedula' : 'orden',
      fecha: textoONull(f.fecha),
      procedimiento: textoONull(f.procedimiento),
      observaciones: textoONull(f.observaciones),
    })),
    cremaciones: cremaciones.map(f => ({
      fecha: textoONull(f.fecha),
      destino_cenizas: textoONull(f.destino_cenizas),
      nombres_reclama_cenizas: textoONull(f.nombres_reclama_cenizas),
      fecha_reclama_cenizas: textoONull(f.fecha_reclama_cenizas),
    })),
    responsables: responsables.map(f => ({
      nombre: textoONull(f.nombres_responsable),
      telefono: textoONull(f.telefonos_responsable),
      parentesco: textoONull(f.parentesco),
      email: textoONull(f.email),
    })),
  }
}

module.exports = { formatoR13, itemsR34, licenciaInhumacion, ordenServicio,
  ordenesDelRango, buscarOrdenes, TOPE_BUSQUEDA, normalizarHora, configurado, ETIQUETA_GRUPO,
  resumenServicios, TOPE_RESUMEN, ordenParque, TOPE_PARQUE }
