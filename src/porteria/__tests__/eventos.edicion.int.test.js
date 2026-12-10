// src/porteria/__tests__/eventos.edicion.int.test.js
// Placas E6…, ids 2601-2699.
const { abrirConexion, crearBdDePrueba } = require('../testing/bd');
const { crearH360Lectura } = require('../services/h360Lectura.service');
const { crearRepositorioMotivos } = require('../repositorios/motivos');
const { crearRepositorioVehiculosExternos } = require('../repositorios/vehiculosExternos');
const { crearServicioEventos } = require('../services/eventos.service');

let conn;
let bd;
let eventos;
const m = {};
let alResolverMotivo = null; // gancho de prueba: corre una vez, justo después de leer el registro y antes de la transacción
const guarda1 = { usuario: 'guarda1', nombre: 'G1', rol: 'guarda', sede_id: 2601, sede_nombre: 'E6' };
const guarda2 = { ...guarda1, usuario: 'guarda2' };
const admin = { usuario: 'admin1', nombre: 'A', rol: 'admin_porteria', sede_id: 2601, sede_nombre: 'E6' };
const errorDe = (p) => p.then(() => undefined, (e) => e);
const estadoDe = async (placa) => (await conn.query('SELECT * FROM por_estado_vehiculo WHERE placa = ?', [placa]))[0][0];
const auditoriaDe = async (id, accion) => (await conn.query(
  "SELECT * FROM por_auditoria WHERE entidad = 'evento' AND entidad_id = ? AND accion = ? ORDER BY id DESC LIMIT 1", [id, accion],
))[0][0];
const salidaPropia = (placa, extra = {}) => ({ sentido: 'SALIDA', placa, motivo_id: m.TANQUEO, conductor_usuario: 'jperez', ...extra });

beforeAll(async () => {
  conn = await abrirConexion();
  bd = crearBdDePrueba();
  for (const t of ['por_eventos', 'por_estado_vehiculo', 'por_vehiculos_externos']) await conn.query(`DELETE FROM ${t} WHERE placa LIKE 'E6%'`);
  for (const t of ['asistencias', 'vehiculos', 'sedes']) await conn.query(`DELETE FROM ${t} WHERE id BETWEEN 2600 AND 2699`);
  await conn.query("INSERT INTO sedes (id, codigo, nombre, ciudad, activo) VALUES (2601, 'E6', 'E6', 'Cúcuta', 1)");
  await conn.query("INSERT INTO vehiculos (id, placa, marca, modelo, tipo, activo) VALUES (2601, 'E6P001', 'F', 'F', 'CARROZA', 1), (2602, 'E6P002', 'F', 'F', 'CARROZA', 1), (2603, 'E6P003', 'F', 'F', 'CARROZA', 1), (2604, 'E6P004', 'F', 'F', 'CARROZA', 1), (2605, 'E6P005', 'F', 'F', 'CARROZA', 1)");
  await conn.query("INSERT INTO asistencias (id, codigo, nombre_ser_querido, contrato, estado) VALUES (2601, 'H360-E6-2601', 'Luis', 'C-6', 'NUEVO'), (2602, 'H360-E6-2602', 'Marta', 'C-7', 'SALA'), (2603, 'H360-E6-2603', 'Rosa', 'C-8', 'ASISTENCIA'), (2604, 'H360-E6-2604', 'Pedro', 'C-9', 'NUEVO')");
  await conn.query("INSERT INTO sedes (id, codigo, nombre, ciudad, activo) VALUES (2602, 'E6N', 'Sede E6 Norte', 'Cúcuta', 1)");
  await conn.query("DELETE FROM por_motivos WHERE codigo = 'E6_MASCOTAS'");
  await conn.query(
    `INSERT INTO por_motivos (codigo, nombre, aplica_propio, aplica_proveedor, tipo_referencia, referencia_obligatoria, opciones, orden, updated_by)
     VALUES ('E6_MASCOTAS', 'Mascotas E6', 1, 1, 'TEXTO', 0, ?, 999, 'prueba')`, [JSON.stringify(['Incineración colectiva', 'Cremación'])]);
  const [motivos] = await conn.query('SELECT id, codigo FROM por_motivos');
  for (const { id, codigo } of motivos) m[codigo] = id;
  const conductores = { buscar: async (u) => ({ conductor: u === 'jperez' ? { usuario: 'jperez', nombre: 'Juan Pérez' } : null, listaCompleta: true }) };
  const motivosBase = crearRepositorioMotivos(bd);
  const motivosConGancho = {
    ...motivosBase,
    obtener: async (id) => {
      const gancho = alResolverMotivo;
      alResolverMotivo = null;
      if (gancho) await gancho();
      return motivosBase.obtener(id);
    },
  };
  eventos = crearServicioEventos({
    bd, h360: crearH360Lectura(bd), conductores, motivos: motivosConGancho, vehiculosExternos: crearRepositorioVehiculosExternos(bd),
  });
});
afterAll(async () => {
  await conn.query("DELETE e FROM por_eventos e JOIN por_motivos m ON m.id = e.motivo_id WHERE m.codigo = 'E6_MASCOTAS'");
  await conn.query("DELETE FROM por_motivos WHERE codigo = 'E6_MASCOTAS'");
  await bd.cerrar();
  await conn.end();
});

describe('traslado de seres queridos', () => {
  test('registra con sede de destino, conserva el destino al corregir otro dato y lo cambia a texto', async () => {
    const r = await eventos.registrar(salidaPropia('E6P005', {
      motivo_id: m.TRASLADO_SERES_QUERIDOS, asistencia_id: 2602, destino_sede_id: 2602,
    }), guarda1);
    expect(r).toMatchObject({ asistencia_id: 2602, referencia: { tipo: 'TRASLADO', codigo: 'H360-E6-2602', destino_sede_id: 2602, destino: 'Sede E6 Norte' } });
    const km = await eventos.corregir(r.id, { kilometraje: 55 }, guarda1);
    expect(km).toMatchObject({ kilometraje: 55, referencia: { destino_sede_id: 2602, destino: 'Sede E6 Norte' } });
    const otro = await eventos.corregir(r.id, { asistencia_id: 2602, destino_sede_id: null, destino_texto: 'Cementerio Central' }, guarda1);
    expect(otro.referencia).toMatchObject({ tipo: 'TRASLADO', destino_sede_id: null, destino: 'Cementerio Central' });
    expect(await errorDe(eventos.corregir(r.id, { asistencia_id: 2601 }, guarda1))).toMatchObject({
      statusCode: 422, message: 'La asistencia no está en encofrado, encuentro ni velación',
    });
    await eventos.anular(r.id, { motivo: 'prueba' }, guarda1);
  });

  test('varios Seres Queridos en un traslado: una fila por cada uno con el mismo destino', async () => {
    await conn.query("UPDATE asistencias SET estado = 'ENCOFRADO' WHERE id = 2604");
    const r = await eventos.registrar(salidaPropia('E6P005', {
      motivo_id: m.TRASLADO_SERES_QUERIDOS, asistencia_ids: [2602, 2604], destino_sede_id: 2602,
    }), guarda1);
    const [filas] = await conn.query("SELECT asistencia_id, grupo_id, referencia_snapshot FROM por_eventos WHERE placa = 'E6P005' AND anulado = 0 ORDER BY id");
    expect(filas.map((f) => [f.asistencia_id, f.grupo_id])).toEqual([[2602, r.id], [2604, r.id]]);
    expect(filas.map((f) => f.referencia_snapshot)).toEqual([
      { tipo: 'TRASLADO', codigo: 'H360-E6-2602', nombre_ser_querido: 'Marta', contrato: 'C-7', destino_sede_id: 2602, destino: 'Sede E6 Norte' },
      { tipo: 'TRASLADO', codigo: 'H360-E6-2604', nombre_ser_querido: 'Pedro', contrato: 'C-9', destino_sede_id: 2602, destino: 'Sede E6 Norte' },
    ]);
    // El destino es del vehículo: al corregirlo cambia en todas las filas del grupo.
    await eventos.corregir(r.id, { motivo_id: m.TRASLADO_SERES_QUERIDOS, asistencia_id: 2602, destino_sede_id: null, destino_texto: 'Cementerio Central' }, guarda1);
    const [despues] = await conn.query("SELECT referencia_snapshot FROM por_eventos WHERE placa = 'E6P005' AND anulado = 0 ORDER BY id");
    expect(despues.map((f) => [f.referencia_snapshot.codigo, f.referencia_snapshot.destino])).toEqual([
      ['H360-E6-2602', 'Cementerio Central'], ['H360-E6-2604', 'Cementerio Central'],
    ]);
    await eventos.anular(r.id, { motivo: 'prueba', todo_el_grupo: true }, guarda1);
    await conn.query("UPDATE asistencias SET estado = 'NUEVO' WHERE id = 2604");
  });
});

describe('varios Seres Queridos: una fila por cada uno', () => {
  const filasDe = async (placa) => (await conn.query(
    'SELECT id, asistencia_id, grupo_id, referencia_snapshot, kilometraje, observaciones, conductores_adicionales, clave_cliente, anulado, evento_par_id FROM por_eventos WHERE placa = ? ORDER BY id', [placa],
  ))[0];
  const grupo = (extra = {}) => salidaPropia('E6P003', {
    motivo_id: m.SERES_QUERIDOS, asistencia_ids: [2601, 2603],
    conductores_adicionales: [{ conductor_otro: true, conductor_nombre: 'Ana Ruiz', conductor_documento: '9' }], ...extra,
  });
  beforeEach(async () => {
    await conn.query("DELETE FROM por_eventos WHERE placa = 'E6P003'");
    await conn.query("DELETE FROM por_estado_vehiculo WHERE placa = 'E6P003'");
  });

  test('registra una fila por Ser Querido, enlazadas por grupo_id, y el estado queda en la última', async () => {
    const r = await eventos.registrar(grupo({ clave_cliente: 'e6-grupo-1' }), guarda1);
    const filas = await filasDe('E6P003');
    expect(filas.map((f) => [f.asistencia_id, f.grupo_id, f.clave_cliente])).toEqual([
      [2601, filas[0].id, 'e6-grupo-1'], [2603, filas[0].id, null],
    ]);
    expect(filas.map((f) => f.referencia_snapshot)).toEqual([
      { tipo: 'ASISTENCIA', codigo: 'H360-E6-2601', nombre_ser_querido: 'Luis', contrato: 'C-6' },
      { tipo: 'ASISTENCIA', codigo: 'H360-E6-2603', nombre_ser_querido: 'Rosa', contrato: 'C-8' },
    ]);
    expect(filas[1].conductores_adicionales).toEqual([{ conductor_usuario: null, conductor_nombre: 'Ana Ruiz', conductor_documento: '9', conductor_otro: true }]);
    expect(r).toMatchObject({ id: filas[0].id, asistencia_id: 2601, grupo_id: filas[0].id });
    expect(r.grupo).toEqual([
      { id: filas[0].id, asistencia_id: 2601, codigo: 'H360-E6-2601', nombre_ser_querido: 'Luis', anulado: false },
      { id: filas[1].id, asistencia_id: 2603, codigo: 'H360-E6-2603', nombre_ser_querido: 'Rosa', anulado: false },
    ]);
    expect(await estadoDe('E6P003')).toMatchObject({ dentro: 0, ultimo_evento_id: filas[1].id, salida_abierta_id: filas[1].id });
    expect(await auditoriaDe(filas[1].id, 'CREAR')).toBeTruthy();
    const [[{ n }]] = await conn.query("SELECT COUNT(*) AS n FROM por_eventos WHERE sentido = 'SALIDA' AND asistencia_id = 2603 AND placa = 'E6P003'");
    expect(n).toBe(1);
    // Un reintento con la misma clave devuelve el registro sin duplicar el grupo.
    expect((await eventos.registrar(grupo({ clave_cliente: 'e6-grupo-1' }), guarda1)).grupo).toHaveLength(2);
    expect(await filasDe('E6P003')).toHaveLength(2);
    // El detalle de cualquier fila trae el grupo completo.
    expect((await eventos.obtener(filas[0].id)).grupo).toHaveLength(2);
  });

  test('un solo Ser Querido no forma grupo', async () => {
    const r = await eventos.registrar(grupo({ asistencia_ids: [2601] }), guarda1);
    expect(r).toMatchObject({ asistencia_id: 2601, grupo_id: null, grupo: null });
  });

  test('corregir: lo compartido pasa a todo el grupo y el Ser Querido solo a su fila', async () => {
    const r = await eventos.registrar(grupo(), guarda1);
    const [a, b] = await filasDe('E6P003');
    await eventos.corregir(b.id, { kilometraje: 30, observaciones: 'llantas' }, guarda1);
    expect((await filasDe('E6P003')).map((f) => [f.kilometraje, f.observaciones])).toEqual([[30, 'llantas'], [30, 'llantas']]);
    expect(await auditoriaDe(a.id, 'CORREGIR')).toBeTruthy();
    await eventos.corregir(a.id, { conductor_usuario: 'jperez', conductor_nombre: 'Juan Pérez', conductor_otro: false, conductores_adicionales: [] }, guarda1);
    expect((await filasDe('E6P003')).map((f) => f.conductores_adicionales)).toEqual([null, null]);
    const cambiada = await eventos.corregir(b.id, { motivo_id: m.SERES_QUERIDOS, asistencia_id: 2604 }, guarda1);
    expect(cambiada).toMatchObject({ asistencia_id: 2604, referencia: { codigo: 'H360-E6-2604' }, kilometraje: 30 });
    expect((await filasDe('E6P003')).map((f) => f.asistencia_id)).toEqual([2601, 2604]);
    expect((await eventos.obtener(r.id)).grupo.map((g) => g.asistencia_id)).toEqual([2601, 2604]);
    expect(await errorDe(eventos.corregir(a.id, { motivo_id: m.LAVADO }, guarda1))).toMatchObject({
      statusCode: 422, message: 'El motivo no se cambia en un registro con varios Seres Queridos; anúlalo y regístralo de nuevo',
    });
    expect(await errorDe(eventos.corregir(a.id, { motivo_id: m.SERES_QUERIDOS, asistencia_ids: [2601, 2603] }, guarda1))).toMatchObject({
      statusCode: 422, message: 'Al corregir se elige un solo Ser Querido; para agregar otro, regístralo de nuevo',
    });
  });

  test('corregir un registro suelto con varios Seres Queridos: 422', async () => {
    const r = await eventos.registrar(grupo({ asistencia_ids: [2601] }), guarda1);
    expect(await errorDe(eventos.corregir(r.id, { motivo_id: m.SERES_QUERIDOS, asistencia_ids: [2601, 2603] }, guarda1))).toMatchObject({
      statusCode: 422, message: 'Al corregir se elige un solo Ser Querido; para agregar otro, regístralo de nuevo',
    });
  });

  test('anular una fila quita solo ese Ser Querido; el ingreso queda pareado con otra fila del grupo', async () => {
    await eventos.registrar(grupo(), guarda1);
    const [a, b] = await filasDe('E6P003');
    const ingreso = await eventos.registrar({ ...salidaPropia('E6P003'), sentido: 'INGRESO' }, guarda1);
    expect(ingreso.evento_par_id).toBe(b.id);
    await eventos.anular(b.id, { motivo: 'no venía' }, guarda1);
    const filas = await filasDe('E6P003');
    expect(filas.map((f) => f.anulado)).toEqual([0, 1, 0]);
    expect(filas[2].evento_par_id).toBe(a.id);
    expect((await eventos.obtener(a.id)).grupo.map((g) => g.anulado)).toEqual([false, true]);
    expect(await estadoDe('E6P003')).toMatchObject({ dentro: 1, ultimo_evento_id: ingreso.id });
  });

  test('anular todo el grupo', async () => {
    await eventos.registrar(grupo(), guarda1);
    const [a, b] = await filasDe('E6P003');
    const r = await eventos.anular(a.id, { motivo: 'mal registrado', todo_el_grupo: true }, guarda1);
    expect(r.anulado).toBe(true);
    expect((await filasDe('E6P003')).map((f) => f.anulado)).toEqual([1, 1]);
    expect(await auditoriaDe(b.id, 'ANULAR')).toBeTruthy();
    expect(await estadoDe('E6P003')).toBeUndefined();
  });
});

describe('motivo con opciones', () => {
  test('exige una de las opciones, la guarda, la conserva al corregir otro dato y la cambia', async () => {
    const ingreso = (extra) => ({
      sentido: 'INGRESO', placa: 'E6X006', tipo_vehiculo: 'PROVEEDOR', motivo_id: m.E6_MASCOTAS, referencia_texto: 'Firulais',
      empresa: 'Vet', conductor_nombre: 'Ana', conductor_documento: '1', ...extra,
    });
    expect(await errorDe(eventos.registrar(ingreso({}), guarda1))).toMatchObject({ statusCode: 422, message: 'Elige una opción' });
    const r = await eventos.registrar(ingreso({ opcion: 'Cremación' }), guarda1);
    expect(r).toMatchObject({ opcion: 'Cremación', referencia_texto: 'Firulais' });
    expect((await eventos.corregir(r.id, { observaciones: 'ok' }, guarda1)).opcion).toBe('Cremación');
    expect((await eventos.corregir(r.id, { opcion: 'Incineración colectiva' }, guarda1)).opcion).toBe('Incineración colectiva');
    expect(await errorDe(eventos.corregir(r.id, { opcion: 'Entierro' }, guarda1))).toMatchObject({ statusCode: 422, message: 'La opción no es válida' });
  });
});

describe('corregir', () => {
  let salida;
  beforeAll(async () => { salida = await eventos.registrar(salidaPropia('E6P001', { kilometraje: 10 }), guarda1); });

  test('el guarda corrige su registro reciente y queda auditado', async () => {
    const corregido = await eventos.corregir(salida.id, { motivo_id: m.LAVADO, kilometraje: 20 }, guarda1, { ip: '10.0.0.6', apiCodigo: 'POR-EVT-004' });
    expect(corregido).toMatchObject({ motivo: { codigo: 'LAVADO' }, kilometraje: 20, corregido_por: 'guarda1', placa: 'E6P001' });
    const aud = await auditoriaDe(salida.id, 'CORREGIR');
    expect(aud).toMatchObject({ usuario: 'guarda1', api_codigo: 'POR-EVT-004' });
    expect(aud.antes.motivo.codigo).toBe('TANQUEO');
    expect(aud.despues.motivo.codigo).toBe('LAVADO');
  });

  test('otro guarda o pasados 15 minutos → 403; el admin sí puede', async () => {
    const permiso = { statusCode: 403, motivo: 'SIN_PERMISO', message: 'Solo puedes corregir o anular tus registros de los últimos 15 minutos' };
    expect(await errorDe(eventos.corregir(salida.id, { kilometraje: 21 }, guarda2))).toMatchObject(permiso);
    await conn.query('UPDATE por_eventos SET registrado_at = NOW() - INTERVAL 16 MINUTE WHERE id = ?', [salida.id]);
    expect(await errorDe(eventos.corregir(salida.id, { kilometraje: 21 }, guarda1))).toMatchObject(permiso);
    expect(await eventos.corregir(salida.id, { kilometraje: 22 }, admin)).toMatchObject({ kilometraje: 22, corregido_por: 'admin1' });
  });

  test('placa o sentido no se corrigen; sin cambios → 400; inexistente → 404', async () => {
    expect(await errorDe(eventos.corregir(salida.id, { sentido: 'INGRESO' }, admin))).toMatchObject({ statusCode: 400 });
    expect(await errorDe(eventos.corregir(salida.id, {}, admin))).toMatchObject({ statusCode: 400, message: 'No hay cambios' });
    expect(await errorDe(eventos.corregir(999999999, { kilometraje: 1 }, admin))).toMatchObject({ statusCode: 404, motivo: 'NO_ENCONTRADO', message: 'El registro no existe' });
  });

  test('lo que no cambia no se revalida contra H360', async () => {
    const ingreso = await eventos.registrar({ sentido: 'INGRESO', placa: 'E6P001', motivo_id: m.SERES_QUERIDOS, asistencia_id: 2601, conductor_usuario: 'jperez' }, guarda1);
    await conn.query("UPDATE asistencias SET estado = 'CERRADO' WHERE id = 2601");
    try {
      expect(await eventos.corregir(ingreso.id, { kilometraje: 30 }, guarda1)).toMatchObject({ kilometraje: 30, asistencia_id: 2601 });
      expect(await errorDe(eventos.corregir(ingreso.id, { asistencia_id: 2601 }, guarda1)))
        .toMatchObject({ statusCode: 422, message: 'La asistencia no existe o ya no está activa' });
    } finally {
      await conn.query("UPDATE asistencias SET estado = 'NUEVO' WHERE id = 2601");
    }
  });

  test('un registro forzado no puede quedar sin observación', async () => {
    const forzado = await eventos.registrar(salidaPropia('E6P001', { forzar: true, observaciones: 'x', sentido: 'INGRESO' }), guarda1);
    expect(forzado.inconsistente).toBe(true);
    expect(await errorDe(eventos.corregir(forzado.id, { observaciones: '' }, guarda1)))
      .toMatchObject({ statusCode: 422, message: 'El registro forzado necesita una observación' });
  });
});

describe('correcciones concurrentes', () => {
  // Determinista: el gancho deja que el admin corrija el mismo registro después de que el guarda lo leyó
  // y antes de que abra su transacción (la ventana exacta de la carrera), sin depender de tiempos.
  test('si otro corrige entre la lectura y la transacción → 409 MODIFICADO y no se pisa su cambio', async () => {
    const ev = await eventos.registrar(salidaPropia('E6P003', { kilometraje: 10 }), guarda1);
    alResolverMotivo = () => eventos.corregir(ev.id, { observaciones: 'del admin' }, admin);
    const err = await errorDe(eventos.corregir(ev.id, { kilometraje: 50 }, guarda1));
    expect(err).toMatchObject({ statusCode: 409, motivo: 'MODIFICADO', message: 'El registro cambió mientras lo editabas. Vuelve a abrirlo.' });
    expect(await eventos.obtener(ev.id)).toMatchObject({ kilometraje: 10, observaciones: 'del admin', corregido_por: 'admin1' });
  });

  test('dos correcciones seguidas (cada una leyendo lo vigente) sí se aplican', async () => {
    const ev = await eventos.registrar(salidaPropia('E6P004', { kilometraje: 1 }), guarda1);
    await eventos.corregir(ev.id, { kilometraje: 2 }, guarda1);
    expect(await eventos.corregir(ev.id, { observaciones: 'ok' }, admin)).toMatchObject({ kilometraje: 2, observaciones: 'ok' });
  });
});

describe('cambio de conductor', () => {
  test('al cambiar el conductor no se heredan los datos del anterior', async () => {
    const ev = await eventos.registrar(salidaPropia('E6P003', { sentido: 'INGRESO', conductor_usuario: undefined, conductor_otro: true, conductor_nombre: 'Pedro', conductor_documento: '99' }), guarda1);
    expect(ev).toMatchObject({ conductor_otro: true, conductor_usuario: null, conductor_nombre: 'Pedro' });
    expect(await eventos.corregir(ev.id, { conductor_usuario: 'jperez' }, guarda1))
      .toMatchObject({ conductor_usuario: 'jperez', conductor_nombre: 'Juan Pérez', conductor_documento: null, conductor_otro: false });
  });

  test('proveedor: si cambia la empresa o el conductor deben venir empresa, nombre y documento', async () => {
    const ev = await eventos.registrar({
      sentido: 'INGRESO', placa: 'E6V003', tipo_vehiculo: 'PROVEEDOR', motivo_id: m.ENTREGA_MERCANCIA, empresa: 'X', conductor_nombre: 'Y', conductor_documento: '1',
    }, guarda1);
    expect(await errorDe(eventos.corregir(ev.id, { conductor_nombre: 'Z' }, guarda1)))
      .toMatchObject({ statusCode: 422, message: 'Escribe la empresa, el nombre y el documento del conductor' });
    expect(await eventos.corregir(ev.id, { empresa: 'W', conductor_nombre: 'Z', conductor_documento: '2' }, guarda1))
      .toMatchObject({ empresa: 'W', conductor_nombre: 'Z', conductor_documento: '2' });
  });
});

describe('anular', () => {
  test('anular el ingreso que cerraba el viaje reabre la salida', async () => {
    const salida = await eventos.registrar(salidaPropia('E6P002'), guarda1);
    const ingreso = await eventos.registrar({ ...salidaPropia('E6P002'), sentido: 'INGRESO' }, guarda1);
    expect(ingreso.evento_par_id).toBe(salida.id);

    const anulado = await eventos.anular(ingreso.id, { motivo: 'Se registró dos veces' }, guarda1, { ip: '10.0.0.7', apiCodigo: 'POR-EVT-005' });
    expect(anulado).toMatchObject({ anulado: true, anulado_por: 'guarda1', anulado_motivo: 'Se registró dos veces', evento_par_id: null });
    expect(await estadoDe('E6P002')).toMatchObject({ dentro: 0, ultimo_evento_id: salida.id, salida_abierta_id: salida.id });
    expect(await auditoriaDe(ingreso.id, 'ANULAR')).toMatchObject({ usuario: 'guarda1', api_codigo: 'POR-EVT-005' });

    expect(await errorDe(eventos.anular(ingreso.id, { motivo: 'otra vez' }, guarda1)))
      .toMatchObject({ statusCode: 409, motivo: 'ANULADO', message: 'El registro ya está anulado' });
    expect(await errorDe(eventos.corregir(ingreso.id, { kilometraje: 1 }, admin)))
      .toMatchObject({ statusCode: 409, motivo: 'ANULADO', message: 'El registro está anulado' });
  });

  test('anular la salida de un viaje cerrado suelta el par y deja el vehículo dentro', async () => {
    const ingresoNuevo = await eventos.registrar({ ...salidaPropia('E6P002'), sentido: 'INGRESO' }, guarda1);
    const ultimaSalida = (await conn.query("SELECT id FROM por_eventos WHERE placa = 'E6P002' AND sentido = 'SALIDA' AND anulado = 0"))[0][0].id;
    await eventos.anular(ultimaSalida, { motivo: 'No salió' }, admin);
    expect((await eventos.obtener(ingresoNuevo.id)).evento_par_id).toBeNull();
    expect(await estadoDe('E6P002')).toMatchObject({ dentro: 1, ultimo_evento_id: ingresoNuevo.id, salida_abierta_id: null });
  });

  test('anular el único evento de una placa borra su estado', async () => {
    const ev = await eventos.registrar({
      sentido: 'INGRESO', placa: 'E6V001', tipo_vehiculo: 'PROVEEDOR', motivo_id: m.ENTREGA_MERCANCIA, empresa: 'X', conductor_nombre: 'Y', conductor_documento: '1',
    }, guarda1);
    await eventos.anular(ev.id, { motivo: 'Placa equivocada' }, guarda1);
    expect(await estadoDe('E6V001')).toBeUndefined();
  });

  test('motivo de más de 255 caracteres → 400', async () => {
    const ev = await eventos.registrar({
      sentido: 'INGRESO', placa: 'E6V004', tipo_vehiculo: 'PROVEEDOR', motivo_id: m.ENTREGA_MERCANCIA, empresa: 'X', conductor_nombre: 'Y', conductor_documento: '1',
    }, guarda1);
    expect(await errorDe(eventos.anular(ev.id, { motivo: 'x'.repeat(256) }, guarda1)))
      .toMatchObject({ statusCode: 400, message: 'El motivo de la anulación es demasiado largo' });
  });

  test('sin motivo → 400; de otro guarda → 403', async () => {
    const ev = await eventos.registrar({
      sentido: 'INGRESO', placa: 'E6V002', tipo_vehiculo: 'PROVEEDOR', motivo_id: m.ENTREGA_MERCANCIA, empresa: 'X', conductor_nombre: 'Y', conductor_documento: '1',
    }, guarda1);
    expect(await errorDe(eventos.anular(ev.id, { motivo: '  ' }, guarda1)))
      .toMatchObject({ statusCode: 400, message: 'Escribe el motivo de la anulación' });
    expect(await errorDe(eventos.anular(ev.id, {}, guarda1))).toMatchObject({ statusCode: 400 });
    expect(await errorDe(eventos.anular(ev.id, { motivo: 'x' }, guarda2))).toMatchObject({ statusCode: 403 });
  });
});
