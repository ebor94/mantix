// Acceso a datos de los registros. Todo el SQL del módulo vive aquí.
const COLUMNAS_PANEL = `id, nombre_completo, documento, telefono, nombre_ser_querido, foto_ancho, foto_alto,
  estado, revisado_at, utm_source, utm_campaign, created_at`;

function crearRepositorioRegistros(bd) {
  async function contarPorDocumento(documento) {
    const [[fila]] = await bd.obtener().query('SELECT COUNT(*) AS n FROM velitas_registros WHERE documento = ?', [documento]);
    return Number(fila.n);
  }

  async function crear(r) {
    const [res] = await bd.obtener().query(
      `INSERT INTO velitas_registros
         (nombre_completo, documento, telefono, nombre_ser_querido, foto_ruta, foto_bytes, foto_ancho, foto_alto,
          acepta_politica, version_politica, fecha_aceptacion, ip, user_agent,
          utm_source, utm_medium, utm_campaign, utm_content, fbclid)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, NOW(), ?, ?, ?, ?, ?, ?, ?)`,
      [r.nombre_completo, r.documento, r.telefono, r.nombre_ser_querido, r.foto_ruta, r.foto_bytes, r.foto_ancho,
        r.foto_alto, r.version_politica, r.ip || null, (r.user_agent || '').slice(0, 500) || null,
        r.utm.utm_source, r.utm.utm_medium, r.utm.utm_campaign, r.utm.utm_content, r.utm.fbclid],
    );
    return res.insertId;
  }

  // Todo el listado: el panel filtra en el navegador (documento y teléfono nunca viajan en la URL).
  async function listar() {
    const pool = bd.obtener();
    const [registros] = await pool.query(`SELECT ${COLUMNAS_PANEL} FROM velitas_registros ORDER BY id DESC`);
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
      `SELECT id, nombre_ser_querido AS nombre, foto_ancho AS ancho, foto_alto AS alto
       FROM velitas_registros WHERE estado = 'aprobada' ORDER BY aprobado_at, id`,
    );
    return filas;
  }

  return { contarPorDocumento, crear, listar, cambiarEstado, fotoPorId, aprobadasParaPantalla };
}

module.exports = { crearRepositorioRegistros };
