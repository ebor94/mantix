/**
 * reapertura.controller.js
 * Solicitud + validación de token para reabrir una sección (F-01..F-07)
 * de una asistencia. Token de 6 dígitos, TTL 30 min, un solo uso.
 */
const db = require('../config/db')
// La regla de «un documento, un caso vivo» se importa de donde vive la
// creación en vez de repetirse acá: si algún día cambia qué estados liberan el
// documento, tiene que cambiar en un solo sitio o las dos puertas —crear y
// editar el F-01— empezarían a aplicar reglas distintas sin que nada avise.
const {
  rolDelConductor, normalizarDocumento, ESTADOS_QUE_LIBERAN_DOCUMENTO,
} = require('./asistencias.controller')
const { normalizarFechaHora } = require('../utils/fecha_hora')
const { notificarAsignacion } = require('../services/asignacionExterna.service')
const gchat = require('../services/googleChat.service')

const ETAPAS_VALIDAS = ['F01','F02','F03','F04','F05','F06','F07']
const ETAPA_LABEL = {
  F01: 'F-01 Información de la solicitud',
  F02: 'F-02 Inventario recibido',
  F03: 'F-03 Inventario retoque',
  F04: 'F-04 Tanatopraxia',
  F05: 'F-05 Encuentro',
  F06: 'F-06 Encofrado',
  F07: 'F-07 Salida no conforme',
}
const TTL_MINUTOS = 30

function genCodigo() {
  return String(Math.floor(100000 + Math.random() * 900000))
}

// POST /api/h360/asistencias/:id/reapertura/solicitar
// body: { etapa, motivo }
async function solicitar(req, res, next) {
  try {
    const { id } = req.params
    const { etapa, motivo } = req.body || {}
    const { usuario, nombre } = req.user

    if (!ETAPAS_VALIDAS.includes(etapa))
      return res.status(400).json({ mensaje: `Etapa inválida (${ETAPAS_VALIDAS.join(', ')})` })
    if (!motivo?.trim() || motivo.trim().length < 8)
      return res.status(400).json({ mensaje: 'El motivo debe tener al menos 8 caracteres.' })

    const [rows] = await db.query('SELECT id, codigo, nombre_ser_querido FROM asistencias WHERE id = ?', [id])
    if (!rows.length) return res.status(404).json({ mensaje: 'Asistencia no encontrada' })
    const a = rows[0]

    // Marca como CANCELADO cualquier token previo ENVIADO para la misma etapa/asistencia
    await db.query(
      `UPDATE reapertura_tokens SET estado='CANCELADO'
       WHERE asistencia_id = ? AND etapa = ? AND estado = 'ENVIADO'`,
      [id, etapa]
    )

    const codigo = genCodigo()
    const expiraAt = new Date(Date.now() + TTL_MINUTOS * 60 * 1000)

    const [ins] = await db.query(
      `INSERT INTO reapertura_tokens
       (asistencia_id, etapa, codigo, motivo, solicitado_por, solicitado_por_nombre, expira_at)
       VALUES (?,?,?,?,?,?,?)`,
      [id, etapa, codigo, motivo.trim(), usuario, nombre || null, expiraAt]
    )

    // Mensaje al aprobador
    const texto =
`🔓 *Solicitud de reapertura de sección*

El usuario *${nombre || usuario}* solicita apertura de la sección *${ETAPA_LABEL[etapa] || etapa}* de la asistencia *${a.codigo}* (${a.nombre_ser_querido || 's/n'}) por motivos de: _${motivo.trim()}_

El token de autorización es: *${codigo}*
Vence: ${expiraAt.toLocaleString('es-CO', { timeZone: 'America/Bogota' })} (Bogotá).`

    const envio = await gchat.enviar(texto)
    if (!envio.ok) console.warn('[reapertura] webhook falló:', envio)

    res.json({
      ok: true,
      solicitud_id: ins.insertId,
      expira_at: expiraAt.toISOString(),
      mensaje: envio.ok
        ? 'Solicitud enviada al aprobador. Ingresa el token que te compartirá.'
        : 'Solicitud registrada, pero el webhook falló. Contacta al administrador.',
    })
  } catch (err) { next(err) }
}

// POST /api/h360/asistencias/:id/reapertura/validar
// body: { etapa, codigo }
// Efecto: si es válido, marca etapa como completado=0 (para F02..F07) y token como USADO.
// F-01 no tiene registro en asistencia_etapas — el frontend usa el estado del token para permitir edición.
async function validar(req, res, next) {
  try {
    const { id } = req.params
    const { etapa, codigo } = req.body || {}
    const { usuario } = req.user

    if (!ETAPAS_VALIDAS.includes(etapa))
      return res.status(400).json({ mensaje: 'Etapa inválida' })
    if (!codigo || !/^\d{6}$/.test(String(codigo).trim()))
      return res.status(400).json({ mensaje: 'El código debe ser de 6 dígitos.' })

    const [rows] = await db.query(
      `SELECT * FROM reapertura_tokens
       WHERE asistencia_id = ? AND etapa = ? AND codigo = ? AND estado = 'ENVIADO'
       ORDER BY id DESC LIMIT 1`,
      [id, etapa, String(codigo).trim()]
    )
    if (!rows.length) return res.status(400).json({ mensaje: 'Código inválido o ya utilizado.' })
    const t = rows[0]

    if (new Date(t.expira_at).getTime() < Date.now()) {
      await db.query(`UPDATE reapertura_tokens SET estado='EXPIRADO' WHERE id = ?`, [t.id])
      return res.status(400).json({ mensaje: 'El código ha expirado. Solicita uno nuevo.' })
    }

    // Marcar token USADO
    await db.query(
      `UPDATE reapertura_tokens SET estado='USADO', usado_por=?, usado_at=NOW() WHERE id = ?`,
      [usuario, t.id]
    )

    // Bajar completado=0 de la etapa (F02..F07). F-01 no está en asistencia_etapas.
    if (etapa !== 'F01') {
      const etapaFull = {
        F02: 'F02_INVENTARIO_CUERPO',
        F03: 'F03_INVENTARIO_RETOQUE',
        F04: 'F04_TANATOPRAXIA',
        F05: 'F05_ENTREGA',
        F06: 'F06_ENCOFRADO',
        F07: 'F07_SALIDA_NO_CONFORME',
      }[etapa]
      // INSERT en vez de UPDATE: una etapa puede autorizarse aunque nunca se
      // haya diligenciado (p. ej. F-03 saltada y necesaria más tarde). Con
      // UPDATE el token se consumía sin efecto visible y parecía que fallaba.
      await db.query(
        `INSERT INTO asistencia_etapas (asistencia_id, etapa, datos, usuario_id, completado)
         VALUES (?, ?, '{}', ?, 0)
         ON DUPLICATE KEY UPDATE completado = 0, updated_at = NOW()`,
        [id, etapaFull, usuario]
      )
    }

    // Historial (para que el coordinador vea la reapertura)
    //
    // estado_hasta lleva 'REAPERTURA' y no NULL: la columna es NOT NULL y este
    // INSERT venía fallando desde septiembre, atrapado por el catch de abajo,
    // así que ninguna de las reaperturas quedó registrada. Una reapertura no
    // es un cambio de estado de la asistencia sino un evento, y por eso
    // estado_desde sí queda en NULL —igual que en las filas de creación— y la
    // pantalla le pone su propia etiqueta.
    try {
      await db.query(
        `INSERT INTO asistencia_historial
          (asistencia_id, estado_desde, estado_hasta, usuario_id, nombre_usuario, comentario)
         VALUES (?, NULL, 'REAPERTURA', ?, ?, ?)`,
        [id, usuario, req.user.nombre || null,
         `REAPERTURA ${etapa}: ${t.motivo} (autorizado por token, solicitado por ${t.solicitado_por_nombre || t.solicitado_por})`]
      )
    } catch (e) {
      // No se bloquea la reapertura si el historial falla, pero el aviso lleva
      // la asistencia: sin ella el log no sirve para encontrar cuál se perdió.
      console.warn(`[reapertura hist] asistencia ${id}:`, e.message)
    }

    res.json({
      ok: true,
      token_id: t.id,
      mensaje: 'Sección desbloqueada. Ya puedes editarla y volver a cerrarla.',
    })
  } catch (err) { next(err) }
}

// PATCH /api/h360/asistencias/:id/f01
// Actualiza campos de F-01 (información de la solicitud). Requiere token USADO
// reciente por el mismo usuario para esta asistencia y etapa='F01'.
const CAMPOS_F01 = [
  'nombre_ser_querido', 'identificacion', 'contrato', 'certificado_defuncion',
  'peso_aproximado', 'edad', 'fecha_fallecimiento', 'hora_fallecimiento',
  'causa_fallecimiento', 'categoria_sanitaria',
  'lugar_asistencia', 'traslado_otra_ciudad', 'ciudad_destino', 'tipo_traslado',
  'destino_final_directo', 'viene_otra_ciudad',
  'nombre_contacto', 'telefono_contacto',
  'conductor', 'conductor_id', 'fecha_contacto', 'fecha_hora_encuentro',
]
async function actualizarF01(req, res, next) {
  try {
    const { id } = req.params
    const { usuario, rol } = req.user
    const { reapertura_token_id, ...cambios } = req.body || {}

    if (rol !== 'admin') {
      if (!reapertura_token_id)
        return res.status(400).json({ mensaje: 'Se requiere token de reapertura para editar F-01.' })
      const [tok] = await db.query(
        `SELECT id FROM reapertura_tokens
         WHERE id = ? AND asistencia_id = ? AND etapa = 'F01'
           AND estado = 'USADO' AND usado_por = ?
           AND usado_at >= (NOW() - INTERVAL 30 MINUTE)`,
        [reapertura_token_id, id, usuario]
      )
      if (!tok.length)
        return res.status(403).json({ mensaje: 'Token de reapertura inválido o expirado.' })
    }

    // Cómo estaba antes: hace falta para saber qué cambió de verdad.
    const [[previa]] = await db.query('SELECT * FROM asistencias WHERE id = ?', [id])
    if (!previa) return res.status(404).json({ mensaje: 'Asistencia no encontrada' })

    const updates = {}
    for (const k of CAMPOS_F01) if (cambios[k] !== undefined) updates[k] = cambios[k]
    // Mismo criterio que al crear: el nombre del ser querido va en mayúsculas.
    if (updates.nombre_ser_querido !== undefined)
      updates.nombre_ser_querido = String(updates.nombre_ser_querido ?? '').trim().toUpperCase()

    // Una vez puesto no se puede dejar en blanco: de él dependen la tarifa y
    // el destinatario de la orden de servicio.
    if (updates.tipo_traslado !== undefined &&
        !['MEDICINA_LEGAL', 'LOCAL', 'INTERMUNICIPAL'].includes(updates.tipo_traslado))
      return res.status(400).json({
        mensaje: 'Indica el tipo de traslado: medicina legal, local o intermunicipal.',
        campo: 'tipo_traslado',
      })

    // Checkbox: llega como booleano y la columna es TINYINT.
    if (updates.traslado_otra_ciudad !== undefined)
      updates.traslado_otra_ciudad = updates.traslado_otra_ciudad ? 1 : 0
    if (updates.destino_final_directo !== undefined)
      updates.destino_final_directo = updates.destino_final_directo ? 1 : 0
    if (updates.viene_otra_ciudad !== undefined)
      updates.viene_otra_ciudad = updates.viene_otra_ciudad ? 1 : 0

    // El encuentro se corrige por acá, no se borra. La pantalla manda todos
    // los campos del F-01 en cada guardado y los casos anteriores a esta
    // función no tienen encuentro, así que un vacío significa «déjalo como
    // está»: si significara «bórralo», editar cualquier otro campo de un caso
    // viejo lo dejaría sin fecha. Un valor escrito pero imposible sí se
    // rechaza, para que nadie guarde un 31 de febrero.
    if (updates.fecha_hora_encuentro !== undefined) {
      const crudo = String(updates.fecha_hora_encuentro ?? '').trim()
      if (!crudo) {
        delete updates.fecha_hora_encuentro
      } else {
        const normalizada = normalizarFechaHora(crudo)
        if (!normalizada)
          return res.status(400).json({
            mensaje: 'La fecha y hora de encuentro no es válida.',
            campo: 'fecha_hora_encuentro',
          })
        updates.fecha_hora_encuentro = normalizada
      }
    }

    /**
     * Un mismo Ser Querido no puede tener dos casos vivos a la vez, y editar el
     * F-01 es la otra puerta por la que se cuela el duplicado: con un token de
     * reapertura se puede cambiarle la identificación a un caso y dejarla igual
     * a la de otro que sigue vivo. Es lo que pasó con el documento 31856441,
     * que terminó con dos expedientes abiertos del mismo servicio y dos trazas
     * de formatos sin saber cuál valía.
     *
     * La diferencia con la creación —y lo que hay que no perder nunca— es el
     * `id <> ?`: la pantalla manda todos los campos del F-01 en cada guardado,
     * así que sin excluir el propio caso cualquier guardado chocaría consigo
     * mismo y nadie podría corregir ni una coma del F-01.
     */
    if (updates.identificacion !== undefined) {
      const documento = normalizarDocumento(updates.identificacion)
      // Si el documento que llega es el que ya tenía, no hay nada que
      // comprobar: ese es el caso corriente —se guarda el F-01 por otro campo—
      // y no vale gastarle una consulta a la base.
      if (documento && documento !== normalizarDocumento(previa.identificacion)) {
        const [yaExiste] = await db.query(
          `SELECT id, codigo, estado, nombre_ser_querido
             FROM asistencias
            WHERE estado NOT IN (${ESTADOS_QUE_LIBERAN_DOCUMENTO.map(() => '?').join(', ')})
              AND id <> ?
              AND UPPER(REGEXP_REPLACE(COALESCE(identificacion, ''), '[^0-9A-Za-z]', '')) = ?
            ORDER BY id DESC
            LIMIT 1`,
          [...ESTADOS_QUE_LIBERAN_DOCUMENTO, id, documento]
        )
        if (yaExiste.length) {
          const otra = yaExiste[0]
          // 409 y no el 400 del resto de los campos de este formato: el dato no
          // está mal escrito, choca con un caso que ya existe. Y se devuelve
          // cuál es, con la misma forma que usa la creación, para que la
          // pantalla reuse el mismo manejo y pueda mandar a la persona a ese
          // caso en vez de dejarla buscándolo a mano en el listado.
          return res.status(409).json({
            mensaje: `Ya existe una asistencia con el documento ${String(updates.identificacion).trim()}: ` +
                     `${otra.codigo} (${otra.estado}) — ${otra.nombre_ser_querido}. ` +
                     'Si el otro se creó por error, hay que desistirlo antes de guardar este documento acá.',
            campo: 'identificacion',
            asistencia: otra,
          })
        }
      }
    }

    // La ciudad solo tiene sentido si va a otra ciudad; y si va, hace falta.
    // Puede venir en este guardado o estar ya registrada.
    if (updates.traslado_otra_ciudad === 1) {
      const ciudad = String(updates.ciudad_destino ?? previa.ciudad_destino ?? '').trim()
      if (!ciudad)
        return res.status(400).json({
          mensaje: 'Indica la ciudad de destino del traslado.',
          campo: 'ciudad_destino',
        })
      updates.ciudad_destino = ciudad
    } else if (updates.traslado_otra_ciudad === 0) {
      updates.ciudad_destino = null
    }

    // Marcar que viene de otra ciudad borra el conductor que hubiera: no hubo
    // traslado nuestro, así que no hay a quién dejar a cargo. Se mira el valor
    // que queda tras este guardado, no solo el que llega, porque puede venir
    // marcado de antes.
    const vieneDeOtraCiudad = updates.viene_otra_ciudad !== undefined
      ? updates.viene_otra_ciudad === 1
      : !!previa.viene_otra_ciudad
    if (vieneDeOtraCiudad) {
      // Lo que llegue de conductor se descarta, y el que hubiera guardado se
      // borra. Se pregunta antes de escribir para no inventar un cambio donde
      // no lo hay: un PATCH que no toca nada debe seguir respondiendo que no
      // hay nada que actualizar.
      delete updates.conductor
      delete updates.conductor_id
      if (previa.conductor || previa.conductor_id) {
        updates.conductor     = null
        updates.conductor_id  = null
        updates.conductor_rol = null
      }
    } else if (updates.conductor_id !== undefined) {
      // Cambiar de conductor cambia quién queda a cargo del caso, así que se
      // vuelve a resolver su rol: de él depende si se exige la desinfección.
      const sam = String(updates.conductor_id ?? '').trim()
      updates.conductor_id  = sam || null
      updates.conductor_rol = sam ? await rolDelConductor(sam) : null
    }
    if (!Object.keys(updates).length)
      return res.status(400).json({ mensaje: 'Nada que actualizar.' })

    await db.query('UPDATE asistencias SET ? WHERE id = ?', [updates, id])
    const [rows] = await db.query('SELECT * FROM asistencias WHERE id = ?', [id])
    const ahora = rows[0]

    // Cambiar de conductor es asignar el caso a otra persona: le llega su
    // aviso por WhatsApp, igual que al crear o al despachar.
    const cambioConductor = !!ahora.conductor_id && ahora.conductor_id !== previa.conductor_id
    const notificacion = cambioConductor
      ? await notificarAsignacion(id, ahora.conductor_id)
      : null

    // Si la orden ya salió y ahora cambia el tipo de traslado, el proveedor
    // tiene en el correo una tarifa que ya no es. No se reenvía sola: un
    // segundo correo igual, sin decir que corrige al primero, confunde más de
    // lo que ayuda. Se avisa para que le digan del cambio.
    //
    // Antes esto se adivinaba del rol del conductor, porque la orden salía al
    // asignar; ahora hay fecha de envío y se pregunta por ella.
    const ordenDesactualizada = !!ahora.orden_servicio_at &&
      ahora.tipo_traslado !== previa.tipo_traslado

    res.json({ ok: true, asistencia: ahora, notificacion, orden_desactualizada: ordenDesactualizada })
  } catch (err) { next(err) }
}

module.exports = { solicitar, validar, actualizarF01 }
