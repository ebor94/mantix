// Acceso a datos de los registros. Todo el SQL del módulo vive aquí.
const COLUMNAS_PANEL = `id, nombre_completo, documento, telefono, correo, nombre_ser_querido, foto_ancho, foto_alto,
  encuadre_zoom, encuadre_x, encuadre_y, estado, revisado_at, utm_source, utm_campaign, created_at`;

// mysql2 entrega DECIMAL como texto: las tres columnas se agrupan en { zoom, x, y } numérico, o null.
function conEncuadre({ encuadre_zoom: zoom, encuadre_x: x, encuadre_y: y, ...fila }) {
  const encuadre = zoom == null || x == null || y == null ? null : { zoom: Number(zoom), x: Number(x), y: Number(y) };
  return { ...fila, encuadre };
}

function crearRepositorioRegistros(bd) {
  async function contarPorDocumento(documento) {
    const [[fila]] = await bd.obtener().query('SELECT COUNT(*) AS n FROM velitas_registros WHERE documento = ?', [documento]);
    return Number(fila.n);
  }

  async function crear(r) {
    const [res] = await bd.obtener().query(
      `INSERT INTO velitas_registros
         (nombre_completo, documento, telefono, correo, nombre_ser_querido, foto_ruta, foto_bytes, foto_ancho, foto_alto,
          recuerdo_token, acepta_politica, version_politica, fecha_aceptacion, ip, user_agent,
          utm_source, utm_medium, utm_campaign, utm_content, fbclid)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, NOW(), ?, ?, ?, ?, ?, ?, ?)`,
      [r.nombre_completo, r.documento, r.telefono, r.correo, r.nombre_ser_querido, r.foto_ruta, r.foto_bytes,
        r.foto_ancho, r.foto_alto, r.recuerdo_token, r.version_politica, r.ip || null, (r.user_agent || '').slice(0, 500) || null,
        r.utm.utm_source, r.utm.utm_medium, r.utm.utm_campaign, r.utm.utm_content, r.utm.fbclid],
    );
    return res.insertId;
  }

  // Todo el listado: el panel filtra en el navegador (documento y teléfono nunca viajan en la URL).
  async function listar() {
    const pool = bd.obtener();
    const [filasRegistros] = await pool.query(`SELECT ${COLUMNAS_PANEL} FROM velitas_registros ORDER BY id DESC`);
    const registros = filasRegistros.map(conEncuadre);
    const [filas] = await pool.query('SELECT estado, COUNT(*) AS n FROM velitas_registros GROUP BY estado');
    const totales = { pendiente: 0, aprobada: 0, rechazada: 0 };
    for (const f of filas) totales[f.estado] = Number(f.n);
    return { registros, totales };
  }

  /** Cambia el estado. Devuelve false si el registro no existe. */
  async function cambiarEstado(id, estado) {
    const [res] = await bd.obtener().query(
      `UPDATE velitas_registros
         SET estado = ?, revisado_at = IF(? = 'pendiente', NULL, NOW()),
             aprobado_at = IF(? = 'aprobada', COALESCE(aprobado_at, NOW(3)), NULL)
       WHERE id = ?`,
      [estado, estado, estado, id],
    );
    return res.affectedRows > 0;
  }

  /** Guarda el encuadre manual (o null para volver al automático). Devuelve false si no existe. */
  async function guardarEncuadre(id, encuadre) {
    const { zoom = null, x = null, y = null } = encuadre || {};
    const [res] = await bd.obtener().query(
      'UPDATE velitas_registros SET encuadre_zoom = ?, encuadre_x = ?, encuadre_y = ? WHERE id = ?',
      [zoom, x, y, id],
    );
    return res.affectedRows > 0;
  }

  /** Cambia la foto por otra versión (girada). El encuadre manual ya no aplica: vuelve al automático. */
  async function reemplazarFoto(id, { foto_ruta: ruta, foto_bytes: bytes, foto_ancho: ancho, foto_alto: alto }) {
    const [res] = await bd.obtener().query(
      `UPDATE velitas_registros SET foto_ruta = ?, foto_bytes = ?, foto_ancho = ?, foto_alto = ?,
              encuadre_zoom = NULL, encuadre_x = NULL, encuadre_y = NULL
       WHERE id = ?`,
      [ruta, bytes, ancho, alto, id],
    );
    return res.affectedRows > 0;
  }

  async function fotoPorId(id, { soloAprobada = false } = {}) {
    const [filas] = await bd.obtener().query(
      `SELECT id, foto_ruta FROM velitas_registros WHERE id = ?${soloAprobada ? " AND estado = 'aprobada'" : ''}`,
      [id],
    );
    return filas[0] || null;
  }

  // Lo único público: nombre del ser querido de las fotos aprobadas, en el orden en que se aprobaron
  // (las recién aprobadas llegan al final y la pantalla las pone al frente).
  async function aprobadasParaPantalla() {
    const [filas] = await bd.obtener().query(
      `SELECT id, nombre_ser_querido AS nombre, foto_ancho AS ancho, foto_alto AS alto,
              encuadre_zoom, encuadre_x, encuadre_y, foto_ruta
       FROM velitas_registros WHERE estado = 'aprobada' ORDER BY aprobado_at, id`,
    );
    // version: cambia cuando la foto se reemplaza (al girarla), para que la pantalla no use la copia en caché.
    return filas.map(({ foto_ruta: ruta, ...f }) => ({ ...conEncuadre(f), version: String(ruta).slice(0, 8) }));
  }

  /** Lo necesario para dibujar la imagen del correo, por su enlace privado (con el encuadre vigente). */
  async function recuerdoPorToken(token) {
    const [filas] = await bd.obtener().query(
      `SELECT foto_ruta, foto_ancho AS ancho, foto_alto AS alto, nombre_ser_querido AS nombre,
              encuadre_zoom, encuadre_x, encuadre_y
       FROM velitas_registros WHERE recuerdo_token = ?`,
      [token],
    );
    return filas[0] ? conEncuadre(filas[0]) : null;
  }

  /**
   * Reserva el envío del correo: solo si está aprobada, tiene correo y aún no se le envió. Devuelve false si
   * no corresponde (o si otra aprobación simultánea ya lo reservó).
   */
  async function reservarCorreo(id) {
    const [res] = await bd.obtener().query(
      `UPDATE velitas_registros SET correo_enviado_at = NOW(), correo_error = NULL
       WHERE id = ? AND estado = 'aprobada' AND correo IS NOT NULL AND recuerdo_token IS NOT NULL
         AND correo_enviado_at IS NULL`,
      [id],
    );
    return res.affectedRows > 0;
  }

  /** Lo necesario para armar el correo de un registro. */
  async function paraCorreo(id) {
    const [filas] = await bd.obtener().query(
      `SELECT nombre_completo AS nombre, correo, nombre_ser_querido AS serQuerido, recuerdo_token AS token,
              foto_ruta, foto_ancho AS ancho, foto_alto AS alto, encuadre_zoom, encuadre_x, encuadre_y
       FROM velitas_registros WHERE id = ?`,
      [id],
    );
    return filas[0] ? conEncuadre(filas[0]) : null;
  }

  /** Resultado del envío del correo: fecha si salió, o el error (se guarda para reintentar a mano). */
  async function marcarCorreo(id, { enviado, error }) {
    await bd.obtener().query(
      'UPDATE velitas_registros SET correo_enviado_at = IF(?, NOW(), NULL), correo_error = ? WHERE id = ?',
      [enviado ? 1 : 0, enviado ? null : String(error || 'error').slice(0, 255), id],
    );
  }

  return {
    contarPorDocumento, crear, listar, cambiarEstado, guardarEncuadre, reemplazarFoto, fotoPorId, aprobadasParaPantalla,
    recuerdoPorToken, reservarCorreo, paraCorreo, marcarCorreo,
  };
}

module.exports = { crearRepositorioRegistros };
