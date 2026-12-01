const { abrirConexion } = require('../testing/bd');
const fs = require('fs');
const path = require('path');
const { aplicarMigraciones, DIR_MIGRACIONES } = require('../scripts/migrador');

let conn;
beforeAll(async () => { conn = await abrirConexion(); });
afterAll(async () => { await conn.end(); });

test('las migraciones quedan registradas y un segundo intento no aplica nada', async () => {
  const [filas] = await conn.query('SELECT nombre FROM por_migraciones ORDER BY nombre');
  expect(filas.map((f) => f.nombre)).toEqual([
    '001_esquema.sql', '002_seed_motivos.sql', '003_vista_movimientos.sql', '004_estado_provisional.sql', '005_siembra_y_otra_sede.sql', '006_sede_sembrada.sql', '007_admin_e_idempotencia.sql',
    '008_traslado_seres_queridos.sql', '009_opciones_motivo.sql', '010_varios_conductores_asistencias.sql',
    '011_fila_por_ser_querido.sql',
  ]);
  expect(await aplicarMigraciones(conn)).toEqual([]);
});

test('008 agrega el motivo de traslado de seres queridos para propios y proveedores de asistencias', async () => {
  const [[m]] = await conn.query(
    `SELECT nombre, aplica_propio, aplica_proveedor_asistencia, aplica_proveedor, aplica_ingreso, aplica_salida,
            tipo_referencia, referencia_obligatoria, activo
       FROM por_motivos WHERE codigo = 'TRASLADO_SERES_QUERIDOS'`,
  );
  expect(m).toEqual({
    nombre: 'Traslado de seres queridos', aplica_propio: 1, aplica_proveedor_asistencia: 1, aplica_proveedor: 0,
    aplica_ingreso: 1, aplica_salida: 1, tipo_referencia: 'TRASLADO', referencia_obligatoria: 1, activo: 1,
  });
});

test('la vista expone el destino del traslado', async () => {
  const [[motivo]] = await conn.query("SELECT id FROM por_motivos WHERE codigo = 'TRASLADO_SERES_QUERIDOS'");
  await conn.query(
    `INSERT INTO por_eventos (sede_id, sentido, tipo_vehiculo, placa, conductor_nombre, motivo_id, asistencia_id,
                              referencia_snapshot, registrado_at, registrado_por)
     VALUES (902, 'SALIDA', 'PROPIO', 'TRA902', 'Juan', ?, 30, ?, '2026-10-30 08:00:00', 'guarda1')`,
    [motivo.id, JSON.stringify({ tipo: 'TRASLADO', codigo: 'H360-30', destino_sede_id: null, destino: 'Cementerio Central' })]);
  const [[fila]] = await conn.query("SELECT referencia_codigo, destino FROM v_por_movimientos WHERE placa = 'TRA902'");
  expect(fila).toEqual({ referencia_codigo: 'H360-30', destino: 'Cementerio Central' });
});

test('009: los motivos existentes quedan sin opciones y la vista expone la opción elegida', async () => {
  const [[{ conOpciones }]] = await conn.query("SELECT COUNT(*) AS conOpciones FROM por_motivos WHERE updated_by = 'seed' AND opciones IS NOT NULL");
  expect(conOpciones).toBe(0);
  const [[motivo]] = await conn.query("SELECT id FROM por_motivos WHERE codigo = 'TANQUEO'");
  await conn.query(
    `INSERT INTO por_eventos (sede_id, sentido, tipo_vehiculo, placa, conductor_nombre, motivo_id, opcion, registrado_at, registrado_por)
     VALUES (902, 'SALIDA', 'PROPIO', 'OPC902', 'Juan', ?, 'Cremación', '2026-10-30 08:00:00', 'guarda1')`, [motivo.id]);
  const [[fila]] = await conn.query("SELECT motivo_nombre, opcion FROM v_por_movimientos WHERE placa = 'OPC902'");
  expect(fila).toEqual({ motivo_nombre: 'Tanqueo', opcion: 'Cremación' });
});

test('010: la vista junta los códigos de varias asistencias y los conductores adicionales', async () => {
  const [[motivo]] = await conn.query("SELECT id FROM por_motivos WHERE codigo = 'SERES_QUERIDOS'");
  const snapshot = { tipo: 'ASISTENCIA', codigo: 'H360-1', asistencias: [{ id: 1, codigo: 'H360-1' }, { id: 2, codigo: 'H360-2' }] };
  const adicionales = [{ conductor_usuario: 'lgomez', conductor_nombre: 'Luis Gómez' }, { conductor_usuario: null, conductor_nombre: 'Ana Ruiz' }];
  await conn.query(
    `INSERT INTO por_eventos (sede_id, sentido, tipo_vehiculo, placa, conductor_nombre, conductores_adicionales, motivo_id, asistencia_id,
                              referencia_snapshot, registrado_at, registrado_por)
     VALUES (902, 'SALIDA', 'PROPIO', 'VAR902', 'Juan', ?, ?, 1, ?, '2026-10-30 08:00:00', 'guarda1'),
            (902, 'SALIDA', 'PROPIO', 'VAR903', 'Juan', NULL, ?, 1, ?, '2026-10-30 08:00:00', 'guarda1')`,
    [JSON.stringify(adicionales), motivo.id, JSON.stringify(snapshot), motivo.id, JSON.stringify({ tipo: 'ASISTENCIA', codigo: 'H360-9' })]);
  const [filas] = await conn.query("SELECT placa, referencia_codigo, conductores_adicionales FROM v_por_movimientos WHERE placa IN ('VAR902', 'VAR903') ORDER BY placa");
  expect(filas).toEqual([
    { placa: 'VAR902', referencia_codigo: 'H360-1, H360-2', conductores_adicionales: 'Luis Gómez, Ana Ruiz' },
    { placa: 'VAR903', referencia_codigo: 'H360-9', conductores_adicionales: null },
  ]);
});

test('011: un registro guardado con varias asistencias se parte en una fila por Ser Querido', async () => {
  const [[motivo]] = await conn.query("SELECT id FROM por_motivos WHERE codigo = 'SERES_QUERIDOS'");
  await conn.query("DELETE FROM por_eventos WHERE placa = 'VAR911'");
  const snapshot = {
    tipo: 'ASISTENCIA', codigo: 'H360-1', nombre_ser_querido: 'Ana', contrato: 'C-1',
    asistencias: [{ id: 91, codigo: 'H360-1', nombre_ser_querido: 'Ana', contrato: 'C-1' }, { id: 92, codigo: 'H360-2', nombre_ser_querido: 'Luis', contrato: null }],
  };
  const [r] = await conn.query(
    `INSERT INTO por_eventos (sede_id, sentido, tipo_vehiculo, placa, conductor_nombre, motivo_id, asistencia_id, referencia_snapshot,
                              kilometraje, observaciones, registrado_at, registrado_por, clave_cliente)
     VALUES (911, 'INGRESO', 'PROPIO', 'VAR911', 'Juan', ?, 91, ?, 12, 'obs', '2026-12-01 08:00:00', 'guarda1', 'var911')`,
    [motivo.id, JSON.stringify(snapshot)]);
  const sql = fs.readFileSync(path.join(DIR_MIGRACIONES, '011_fila_por_ser_querido.sql'), 'utf8');
  const datos = sql.slice(sql.indexOf('-- datos'));
  await conn.query(datos);
  await conn.query(datos); // idempotente
  const [filas] = await conn.query(
    "SELECT id, asistencia_id, grupo_id, referencia_snapshot, kilometraje, observaciones, registrado_at, clave_cliente FROM por_eventos WHERE placa = 'VAR911' ORDER BY id");
  expect(filas.map((f) => [f.asistencia_id, f.grupo_id, f.kilometraje, f.observaciones, f.clave_cliente])).toEqual([
    [91, r.insertId, 12, 'obs', 'var911'], [92, r.insertId, 12, 'obs', null],
  ]);
  expect(filas.map((f) => f.referencia_snapshot)).toEqual([
    { tipo: 'ASISTENCIA', codigo: 'H360-1', nombre_ser_querido: 'Ana', contrato: 'C-1' },
    { tipo: 'ASISTENCIA', codigo: 'H360-2', nombre_ser_querido: 'Luis', contrato: null },
  ]);
  expect(String(filas[1].registrado_at)).toBe(String(filas[0].registrado_at));
});

test('el seed crea los 12 motivos con su configuración', async () => {
  const [motivos] = await conn.query(
    `SELECT codigo, aplica_propio, aplica_proveedor_asistencia, aplica_proveedor,
            tipo_referencia, referencia_obligatoria
       FROM por_motivos WHERE updated_by = 'seed' AND codigo <> 'TRASLADO_SERES_QUERIDOS' ORDER BY orden`,
  );
  expect(motivos).toHaveLength(12);
  const porCodigo = Object.fromEntries(motivos.map((m) => [m.codigo, m]));
  expect(porCodigo.SERES_QUERIDOS).toMatchObject({ aplica_propio: 1, tipo_referencia: 'ASISTENCIA', referencia_obligatoria: 1 });
  expect(porCodigo.EXEQUIAS).toMatchObject({ tipo_referencia: 'EXEQUIA', referencia_obligatoria: 1 });
  expect(porCodigo.TANQUEO).toMatchObject({ tipo_referencia: 'NINGUNA', referencia_obligatoria: 0 });
  expect(porCodigo.SERES_QUERIDOS_TERCERIZADA).toMatchObject({
    aplica_propio: 0, aplica_proveedor_asistencia: 1, aplica_proveedor: 0, tipo_referencia: 'ASISTENCIA',
  });
  expect(porCodigo.OTRO).toMatchObject({
    aplica_propio: 0, aplica_proveedor_asistencia: 1, aplica_proveedor: 1, tipo_referencia: 'TEXTO', referencia_obligatoria: 1,
  });
});

test('la vista calcula duración y km del viaje con par y omite anulados', async () => {
  await conn.query("INSERT INTO sedes (id, codigo, nombre, ciudad, activo) VALUES (901, 'S901', 'Sede vista', 'Cúcuta', 1)");
  await conn.query("INSERT INTO vehiculos (id, placa, marca, modelo, tipo, activo) VALUES (901, 'VIS901', 'Ford', 'X', 'CARROZA', 1)");
  const [[motivo]] = await conn.query("SELECT id FROM por_motivos WHERE codigo = 'TANQUEO'");
  const [salida] = await conn.query(
    `INSERT INTO por_eventos (sede_id, sentido, tipo_vehiculo, placa, vehiculo_id, conductor_nombre, motivo_id,
                              kilometraje, registrado_at, registrado_por)
     VALUES (901, 'SALIDA', 'PROPIO', 'VIS901', 901, 'Juan', ?, 1000, '2026-10-30 08:00:00', 'guarda1')`, [motivo.id]);
  await conn.query(
    `INSERT INTO por_eventos (sede_id, sentido, tipo_vehiculo, placa, vehiculo_id, conductor_nombre, motivo_id,
                              kilometraje, evento_par_id, registrado_at, registrado_por)
     VALUES (901, 'INGRESO', 'PROPIO', 'VIS901', 901, 'Juan', ?, 1042, ?, '2026-10-30 09:30:00', 'guarda1')`,
    [motivo.id, salida.insertId]);
  await conn.query(
    `INSERT INTO por_eventos (sede_id, sentido, tipo_vehiculo, placa, conductor_nombre, motivo_id,
                              registrado_at, registrado_por, anulado)
     VALUES (901, 'SALIDA', 'PROPIO', 'VIS901', 'Juan', ?, '2026-10-30 10:00:00', 'guarda1', 1)`, [motivo.id]);

  const [filas] = await conn.query(
    "SELECT sentido, sede_nombre, motivo_codigo, duracion_min, km_recorridos FROM v_por_movimientos WHERE placa = 'VIS901' ORDER BY registrado_at",
  );
  expect(filas).toEqual([
    { sentido: 'SALIDA', sede_nombre: 'Sede vista', motivo_codigo: 'TANQUEO', duracion_min: null, km_recorridos: null },
    { sentido: 'INGRESO', sede_nombre: 'Sede vista', motivo_codigo: 'TANQUEO', duracion_min: 90, km_recorridos: 42 },
  ]);
});

test('por_estado_vehiculo tiene la placa como clave primaria', async () => {
  const [[pk]] = await conn.query(
    `SELECT GROUP_CONCAT(COLUMN_NAME) AS columnas FROM information_schema.KEY_COLUMN_USAGE
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'por_estado_vehiculo' AND CONSTRAINT_NAME = 'PRIMARY'`,
  );
  expect(pk.columnas).toBe('placa');
});

test('por_estado_vehiculo admite la fila provisional (sin eventos)', async () => {
  const [columnas] = await conn.query(
    `SELECT COLUMN_NAME AS columna, IS_NULLABLE AS nula FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'por_estado_vehiculo'
        AND COLUMN_NAME IN ('tipo_vehiculo', 'sede_id', 'ultimo_evento_id') ORDER BY COLUMN_NAME`,
  );
  expect(columnas).toEqual([
    { columna: 'sede_id', nula: 'YES' },
    { columna: 'tipo_vehiculo', nula: 'YES' },
    { columna: 'ultimo_evento_id', nula: 'YES' },
  ]);
});

test('007: clave_cliente única por usuario y ELIMINAR en la auditoría', async () => {
  const [[col]] = await conn.query(
    `SELECT CHARACTER_MAXIMUM_LENGTH AS largo, IS_NULLABLE AS nulo FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'por_eventos' AND COLUMN_NAME = 'clave_cliente'`,
  );
  expect(col).toEqual({ largo: 64, nulo: 'YES' });
  const [indice] = await conn.query(
    `SELECT COLUMN_NAME AS columna, NON_UNIQUE AS noUnico FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'por_eventos' AND INDEX_NAME = 'uq_por_eventos_clave'
      ORDER BY SEQ_IN_INDEX`,
  );
  expect(indice).toEqual([{ columna: 'registrado_por', noUnico: 0 }, { columna: 'clave_cliente', noUnico: 0 }]);
  const [[accion]] = await conn.query(
    `SELECT COLUMN_TYPE AS tipo FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'por_auditoria' AND COLUMN_NAME = 'accion'`,
  );
  expect(accion.tipo).toBe("enum('CREAR','CORREGIR','ANULAR','FORZAR','SEMBRAR','ELIMINAR')");
});
