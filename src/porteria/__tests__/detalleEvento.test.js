// src/porteria/__tests__/detalleEvento.test.js
const { leerEntradaRegistro, leerCambiosCorreccion, crearResolutorDetalle, porSerQuerido } = require('../services/detalleEvento');

const errorDe = async (fn) => { try { await fn(); return undefined; } catch (e) { return e; } };
const errorSync = (fn) => { try { fn(); return undefined; } catch (e) { return e; } };

const MOTIVOS = {
  1: { id: 1, codigo: 'TANQUEO', nombre: 'Tanqueo', tipo_referencia: 'NINGUNA', referencia_obligatoria: false, activo: true,
    aplica_propio: true, aplica_proveedor_asistencia: false, aplica_proveedor: false, aplica_ingreso: true, aplica_salida: true },
  2: { id: 2, codigo: 'SERES_QUERIDOS', nombre: 'Seres queridos', tipo_referencia: 'ASISTENCIA', referencia_obligatoria: true, activo: true,
    aplica_propio: true, aplica_proveedor_asistencia: false, aplica_proveedor: false, aplica_ingreso: true, aplica_salida: true },
  3: { id: 3, codigo: 'EXEQUIAS', nombre: 'Exequias', tipo_referencia: 'EXEQUIA', referencia_obligatoria: true, activo: true,
    aplica_propio: true, aplica_proveedor_asistencia: false, aplica_proveedor: false, aplica_ingreso: true, aplica_salida: true },
  4: { id: 4, codigo: 'OTRO', nombre: 'Otro', tipo_referencia: 'TEXTO', referencia_obligatoria: true, activo: true,
    aplica_propio: false, aplica_proveedor_asistencia: true, aplica_proveedor: true, aplica_ingreso: true, aplica_salida: true },
  6: { id: 6, codigo: 'TRASLADO_SERES_QUERIDOS', nombre: 'Traslado de seres queridos', tipo_referencia: 'TRASLADO', referencia_obligatoria: true, activo: true,
    aplica_propio: true, aplica_proveedor_asistencia: true, aplica_proveedor: false, aplica_ingreso: true, aplica_salida: true },
  7: { id: 7, codigo: 'MASCOTAS', nombre: 'Mascotas', tipo_referencia: 'TEXTO', referencia_obligatoria: false, activo: true,
    opciones: ['Incineración colectiva', 'Cremación'],
    aplica_propio: true, aplica_proveedor_asistencia: false, aplica_proveedor: false, aplica_ingreso: true, aplica_salida: true },
  5: { id: 5, codigo: 'VIEJO', nombre: 'Viejo', tipo_referencia: 'NINGUNA', referencia_obligatoria: false, activo: false,
    aplica_propio: true, aplica_proveedor_asistencia: true, aplica_proveedor: true, aplica_ingreso: true, aplica_salida: true },
};

function resolutor({ listaCompleta = true } = {}) {
  const h360 = {
    obtenerAsistenciaVigente: jest.fn(async (id) => ({
      10: { id: 10, codigo: 'H360-10', nombre_ser_querido: 'María', contrato: 'C-1', estado: 'NUEVO' },
      12: { id: 12, codigo: 'H360-12', nombre_ser_querido: 'Pedro', contrato: 'C-2', estado: 'ASISTENCIA' },
    }[id] || null)),
    obtenerAsistenciaEnTraslado: jest.fn(async (id) => ({
      30: { id: 30, codigo: 'H360-30', nombre_ser_querido: 'Luis', contrato: 'C-3', estado: 'SALA' },
      31: { id: 31, codigo: 'H360-31', nombre_ser_querido: 'Rosa', contrato: 'C-4', estado: 'ENCOFRADO' },
    }[id] || null)),
    obtenerSede: jest.fn(async (id) => (id === 2 ? { id: 2, codigo: 'S2', nombre: 'Sede Norte', ciudad: 'Cúcuta' } : null)),
    obtenerExequiaVigente: jest.fn(async (id) => (id === 20 ? { id: 20, tipo: 'Misa', fecha: '2026-10-30', hora: '10:00', asistencia_codigo: 'H360-10', nombre_ser_querido: 'María' } : null)),
  };
  const LISTA_AD = { jperez: { usuario: 'jperez', nombre: 'Juan Pérez' }, lgomez: { usuario: 'lgomez', nombre: 'Luis Gómez' } };
  const conductores = { buscar: jest.fn(async (u) => ({ conductor: LISTA_AD[u] || null, listaCompleta })) };
  const motivos = { obtener: jest.fn(async (id) => MOTIVOS[id] || null) };
  return { r: crearResolutorDetalle({ h360, conductores, motivos }), h360, conductores };
}

describe('leerEntradaRegistro', () => {
  const valida = { sentido: 'SALIDA', placa: ' abc-123 ', motivo_id: '1' };

  test('clave_cliente: opcional y con formato', () => {
    expect(leerEntradaRegistro(valida).clave_cliente).toBeNull();
    expect(leerEntradaRegistro({ ...valida, clave_cliente: '' }).clave_cliente).toBeNull();
    const uuid = '3f2c9a1e-7b4d-4c2a-9e1f-0a1b2c3d4e5f';
    expect(leerEntradaRegistro({ ...valida, clave_cliente: uuid }).clave_cliente).toBe(uuid);
    for (const mala of ['corta', 'a'.repeat(65), 'con espacio 1234', 12345678, { a: 1 }]) {
      expect(errorSync(() => leerEntradaRegistro({ ...valida, clave_cliente: mala }))).toMatchObject({
        statusCode: 400, motivo: 'VALIDACION', message: 'Clave de registro inválida',
      });
    }
  });

  test('destino del traslado: sede como entero y texto recortado', () => {
    expect(leerEntradaRegistro(valida)).toMatchObject({ destino_sede_id: null, destino_texto: null });
    expect(leerEntradaRegistro({ ...valida, destino_sede_id: '2', destino_texto: '  Ocaña ' })).toMatchObject({ destino_sede_id: 2, destino_texto: 'Ocaña' });
    expect(errorSync(() => leerEntradaRegistro({ ...valida, destino_texto: 'x'.repeat(151) }))).toMatchObject({ statusCode: 400 });
    expect(errorSync(() => leerEntradaRegistro({ ...valida, destino_sede_id: 'x' }))).toMatchObject({ statusCode: 400 });
    expect(leerCambiosCorreccion({ destino_texto: 'Ocaña' })).toEqual({ destino_texto: 'Ocaña' });
  });

  test('asistencia_ids: lista de enteros sin repetir, de 1 a 10', () => {
    expect(leerEntradaRegistro(valida).asistencia_ids).toBeNull()
    expect(leerEntradaRegistro({ ...valida, asistencia_ids: [] }).asistencia_ids).toBeNull()
    expect(leerEntradaRegistro({ ...valida, asistencia_ids: ['10', 12] }).asistencia_ids).toEqual([10, 12])
    for (const [mala, message] of [
      ['10', 'Valor inválido en asistencias'], [[10, 'x'], 'Valor inválido en asistencias'],
      [[10, 10], 'Las asistencias se repiten'], [Array.from({ length: 11 }, (_, i) => i + 1), 'Máximo 10 asistencias'],
    ]) {
      expect(errorSync(() => leerEntradaRegistro({ ...valida, asistencia_ids: mala }))).toMatchObject({ statusCode: 400, message });
    }
    expect(leerCambiosCorreccion({ asistencia_ids: [10, 12] })).toEqual({ asistencia_ids: [10, 12] });
  });

  test('conductores_adicionales: lista de hasta 3 con textos recortados', () => {
    expect(leerEntradaRegistro(valida).conductores_adicionales).toEqual([]);
    expect(leerEntradaRegistro({ ...valida, conductores_adicionales: [{ conductor_usuario: ' lgomez ', conductor_nombre: ' Luis ' }, { conductor_otro: true, conductor_nombre: 'Ana', conductor_documento: '9' }] })
      .conductores_adicionales).toEqual([
      { conductor_usuario: 'lgomez', conductor_nombre: 'Luis', conductor_documento: null, conductor_otro: false },
      { conductor_usuario: null, conductor_nombre: 'Ana', conductor_documento: '9', conductor_otro: true },
    ]);
    for (const [mala, message] of [
      [{ a: 1 }, 'Valor inválido en conductores'], [['x'], 'Valor inválido en conductores'],
      [Array.from({ length: 4 }, () => ({ conductor_nombre: 'X' })), 'Máximo 4 conductores'],
    ]) {
      expect(errorSync(() => leerEntradaRegistro({ ...valida, conductores_adicionales: mala }))).toMatchObject({ statusCode: 400, message });
    }
    expect(leerCambiosCorreccion({ conductores_adicionales: [] })).toEqual({ conductores_adicionales: [] });
  });

  test('opción: texto recortado y corregible', () => {
    expect(leerEntradaRegistro(valida).opcion).toBeNull();
    expect(leerEntradaRegistro({ ...valida, opcion: ' Cremación ' }).opcion).toBe('Cremación');
    expect(errorSync(() => leerEntradaRegistro({ ...valida, opcion: 'x'.repeat(61) }))).toMatchObject({ statusCode: 400 });
    expect(leerCambiosCorreccion({ opcion: 'Cremación' })).toEqual({ opcion: 'Cremación' });
  });

  test('normaliza placa y números, booleanos por defecto en false', () => {
    expect(leerEntradaRegistro(valida)).toMatchObject({
      sentido: 'SALIDA', placa: 'ABC123', tipo_vehiculo: null, motivo_id: 1, forzar: false, guardar_en_catalogo: false,
      conductor_otro: false, kilometraje: null, observaciones: null,
    });
  });

  test.each([
    [{ ...valida, sentido: 'ENTRADA' }, 'Indica si es ingreso o salida'],
    [{ ...valida, placa: ' - ' }, 'Indica la placa'],
    [{ ...valida, placa: 12 }, 'Indica la placa'],
    [{ ...valida, motivo_id: undefined }, 'Indica el motivo'],
    [{ ...valida, motivo_id: 'x' }, 'Valor inválido en motivo'],
    [{ ...valida, tipo_vehiculo: 'CAMION' }, 'Tipo de vehículo inválido'],
    [{ ...valida, kilometraje: -1 }, 'Valor inválido en kilometraje'],
    [{ ...valida, motivo_id: true }, 'Valor inválido en motivo'],
    [{ ...valida, kilometraje: [5] }, 'Valor inválido en kilometraje'],
    [{ ...valida, placa: 'A'.repeat(21) }, 'La placa es demasiado larga'],
    [{ ...valida, observaciones: 'x'.repeat(501) }, 'Texto demasiado largo en observaciones'],
  ])('%p → 400 %s', (body, message) => {
    expect(errorSync(() => leerEntradaRegistro(body))).toMatchObject({ statusCode: 400, motivo: 'VALIDACION', message });
  });

  test('entero en blanco (solo espacios) → null', () => {
    expect(leerEntradaRegistro({ ...valida, kilometraje: ' ' }).kilometraje).toBeNull();
  });
});

describe('leerCambiosCorreccion', () => {
  test('solo los campos presentes', () => {
    expect(leerCambiosCorreccion({ kilometraje: '20', observaciones: ' ok ' })).toEqual({ kilometraje: 20, observaciones: 'ok' });
  });
  test('placa, sentido, tipo o sede no se corrigen', () => {
    expect(errorSync(() => leerCambiosCorreccion({ placa: 'X' }))).toMatchObject({
      statusCode: 400, message: 'La placa, el sentido, el tipo y la sede no se corrigen: anula el registro y regístralo de nuevo',
    });
  });
  test('sin cambios → 400', () => {
    expect(errorSync(() => leerCambiosCorreccion({ otra_cosa: 1 }))).toMatchObject({ statusCode: 400, message: 'No hay cambios' });
  });
  test('quitar el motivo → 400', () => {
    expect(errorSync(() => leerCambiosCorreccion({ motivo_id: null }))).toMatchObject({ statusCode: 400, message: 'Indica el motivo' });
  });
});

describe('resolver', () => {
  const propio = (datos) => ({ tipo: 'PROPIO', sentido: 'SALIDA', datos: { motivo_id: 1, conductor_usuario: 'jperez', ...datos } });

  test('propio con conductor del AD: nombre de la lista, sin referencia, con kilometraje', async () => {
    const { r } = resolutor();
    expect(await r.resolver(propio({ kilometraje: 100, observaciones: 'ok', asistencia_id: 10 }))).toEqual({
      motivo: { id: 1, codigo: 'TANQUEO', nombre: 'Tanqueo' },
      columnas: {
        motivo_id: 1, asistencia_id: null, exequia_id: null, referencia_texto: null, referencia_snapshot: null,
        conductor_usuario: 'jperez', conductor_nombre: 'Juan Pérez', conductor_documento: null, conductor_otro: false,
        empresa: null, conductores_adicionales: null, kilometraje: 100, observaciones: 'ok', opcion: null,
      },
    });
  });

  test('motivo inexistente, inactivo o que no aplica → 422', async () => {
    const { r } = resolutor();
    for (const datos of [{ motivo_id: 99 }, { motivo_id: 5 }, { motivo_id: 4 }]) {
      expect(await errorDe(() => r.resolver(propio(datos)))).toMatchObject({
        statusCode: 422, motivo: 'VALIDACION', message: 'El motivo no aplica a este vehículo o sentido',
      });
    }
  });

  test('conservar.referencia con motivo inexistente → 422 con el mensaje de motivo', async () => {
    const { r } = resolutor();
    const datos = { motivo_id: 99, conductor_usuario: 'jperez' };
    expect(await errorDe(() => r.resolver({ tipo: 'PROPIO', sentido: 'SALIDA', datos, conservar: { referencia: true, conductor: true } }))).toMatchObject({
      statusCode: 422, motivo: 'VALIDACION', message: 'El motivo no aplica a este vehículo o sentido',
    });
  });

  test('conservar.referencia con motivo inactivo se resuelve y copia la referencia', async () => {
    const { r } = resolutor();
    const datos = {
      motivo_id: 5, asistencia_id: 11, exequia_id: null, referencia_texto: null, referencia_snapshot: { codigo: 'VIEJA' },
      conductor_usuario: 'jperez', conductor_nombre: 'Juan Pérez', conductor_documento: null, conductor_otro: false, empresa: null,
      kilometraje: null, observaciones: null,
    };
    const { columnas } = await r.resolver({ tipo: 'PROPIO', sentido: 'SALIDA', datos, conservar: { referencia: true, conductor: true } });
    expect(columnas).toMatchObject({ motivo_id: 5, asistencia_id: 11, referencia_snapshot: { codigo: 'VIEJA' } });
  });

  test('asistencia: obligatoria, vigente y con snapshot', async () => {
    const { r } = resolutor();
    expect(await errorDe(() => r.resolver(propio({ motivo_id: 2 })))).toMatchObject({ statusCode: 422, message: 'Selecciona la asistencia' });
    expect(await errorDe(() => r.resolver(propio({ motivo_id: 2, asistencia_id: 11 })))).toMatchObject({ message: 'La asistencia no existe o ya no está activa' });
    const { columnas } = await r.resolver(propio({ motivo_id: 2, asistencia_id: 10, exequia_id: 20, referencia_texto: 'x' }));
    expect(columnas).toMatchObject({
      asistencia_id: 10, exequia_id: null, referencia_texto: null,
      referencia_snapshot: { tipo: 'ASISTENCIA', codigo: 'H360-10', nombre_ser_querido: 'María', contrato: 'C-1' },
    });
  });

  test('asistencia: varias en un registro; la primera queda en asistencia_id', async () => {
    const { r } = resolutor();
    const { columnas } = await r.resolver(propio({ motivo_id: 2, asistencia_ids: [12, 10] }));
    expect(columnas).toMatchObject({
      asistencia_id: 12,
      referencia_snapshot: {
        tipo: 'ASISTENCIA', codigo: 'H360-12', nombre_ser_querido: 'Pedro', contrato: 'C-2',
        asistencias: [
          { id: 12, codigo: 'H360-12', nombre_ser_querido: 'Pedro', contrato: 'C-2' },
          { id: 10, codigo: 'H360-10', nombre_ser_querido: 'María', contrato: 'C-1' },
        ],
      },
    });
    expect(await errorDe(() => r.resolver(propio({ motivo_id: 2, asistencia_ids: [10, 11] })))).toMatchObject({
      statusCode: 422, message: 'La asistencia no existe o ya no está activa',
    });
    const una = await r.resolver(propio({ motivo_id: 2, asistencia_ids: [10] }));
    expect(una.columnas.referencia_snapshot).not.toHaveProperty('asistencias');
  });

  test('traslado: varias asistencias con un mismo destino; cada una debe estar en traslado', async () => {
    const { r } = resolutor();
    const { columnas } = await r.resolver(propio({ motivo_id: 6, asistencia_ids: [30, 31], destino_sede_id: 2 }));
    expect(columnas).toMatchObject({
      asistencia_id: 30,
      referencia_snapshot: {
        tipo: 'TRASLADO', codigo: 'H360-30', destino_sede_id: 2, destino: 'Sede Norte',
        asistencias: [
          { id: 30, codigo: 'H360-30', nombre_ser_querido: 'Luis', contrato: 'C-3' },
          { id: 31, codigo: 'H360-31', nombre_ser_querido: 'Rosa', contrato: 'C-4' },
        ],
      },
    });
    expect(await errorDe(() => r.resolver(propio({ motivo_id: 6, asistencia_ids: [30, 32], destino_sede_id: 2 })))).toMatchObject({
      statusCode: 422, message: 'La asistencia no está en encofrado, encuentro ni velación',
    });
    const { columnas: una } = await r.resolver(propio({ motivo_id: 6, asistencia_ids: [30], destino_sede_id: 2 }));
    expect(una.asistencia_id).toBe(30);
    expect(una.referencia_snapshot).not.toHaveProperty('asistencias');
  });

  test('conductores adicionales: se validan como el principal y no se repiten', async () => {
    const { r } = resolutor();
    const { columnas } = await r.resolver(propio({ conductores_adicionales: [
      { conductor_usuario: 'lgomez', conductor_nombre: 'X', conductor_otro: false },
      { conductor_usuario: null, conductor_nombre: 'Ana Ruiz', conductor_documento: '9', conductor_otro: true },
    ] }));
    expect(columnas.conductores_adicionales).toEqual([
      { conductor_usuario: 'lgomez', conductor_nombre: 'Luis Gómez', conductor_documento: null, conductor_otro: false },
      { conductor_usuario: null, conductor_nombre: 'Ana Ruiz', conductor_documento: '9', conductor_otro: true },
    ]);
    expect(await errorDe(() => r.resolver(propio({ conductores_adicionales: [{ conductor_usuario: 'jperez' }] })))).toMatchObject({
      statusCode: 422, message: 'Un conductor está repetido',
    });
    expect(await errorDe(() => r.resolver(propio({ conductores_adicionales: [{ conductor_otro: true }] })))).toMatchObject({
      statusCode: 422, message: 'Escribe el nombre del conductor',
    });
  });

  test('conductores adicionales de un proveedor: nombre y documento, con la empresa del registro', async () => {
    const { r } = resolutor();
    const proveedor = (extra) => ({ tipo: 'PROVEEDOR', sentido: 'INGRESO', datos: {
      motivo_id: 4, referencia_texto: 'x', empresa: 'Flores', conductor_nombre: 'Luis', conductor_documento: '1', ...extra,
    } });
    const { columnas } = await r.resolver(proveedor({ conductores_adicionales: [{ conductor_nombre: 'Ana', conductor_documento: '2' }] }));
    expect(columnas.conductores_adicionales).toEqual([{ conductor_usuario: null, conductor_nombre: 'Ana', conductor_documento: '2', conductor_otro: false }]);
    expect(await errorDe(() => r.resolver(proveedor({ conductores_adicionales: [{ conductor_nombre: 'Ana' }] })))).toMatchObject({ statusCode: 422 });
    expect(await errorDe(() => r.resolver(proveedor({ conductores_adicionales: [{ conductor_nombre: 'Otro', conductor_documento: '1' }] })))).toMatchObject({
      message: 'Un conductor está repetido',
    });
  });

  test('traslado: asistencia en encofrado, encuentro o sala y destino obligatorio', async () => {
    const { r, h360 } = resolutor();
    expect(await errorDe(() => r.resolver(propio({ motivo_id: 6, destino_sede_id: 2 })))).toMatchObject({ statusCode: 422, message: 'Selecciona la asistencia' });
    expect(await errorDe(() => r.resolver(propio({ motivo_id: 6, asistencia_id: 10, destino_sede_id: 2 })))).toMatchObject({
      statusCode: 422, message: 'La asistencia no está en encofrado, encuentro ni velación',
    });
    expect(await errorDe(() => r.resolver(propio({ motivo_id: 6, asistencia_id: 30 })))).toMatchObject({ statusCode: 422, message: 'Elige el destino' });
    expect(await errorDe(() => r.resolver(propio({ motivo_id: 6, asistencia_id: 30, destino_sede_id: 9 })))).toMatchObject({
      statusCode: 422, message: 'La sede de destino no existe',
    });
    const conSede = await r.resolver(propio({ motivo_id: 6, asistencia_id: 30, destino_sede_id: 2, destino_texto: 'ignorado', referencia_texto: 'x' }));
    expect(h360.obtenerAsistenciaEnTraslado).toHaveBeenCalledWith(30);
    expect(conSede.columnas).toMatchObject({
      asistencia_id: 30, exequia_id: null, referencia_texto: null,
      referencia_snapshot: { tipo: 'TRASLADO', codigo: 'H360-30', nombre_ser_querido: 'Luis', contrato: 'C-3', destino_sede_id: 2, destino: 'Sede Norte' },
    });
    const conTexto = await r.resolver({ tipo: 'PROVEEDOR_ASISTENCIA', sentido: 'INGRESO', datos: {
      motivo_id: 6, asistencia_id: 30, destino_texto: 'Cementerio Central', empresa: 'Funeraria X', conductor_nombre: 'Ana', conductor_documento: '1',
    } });
    expect(conTexto.columnas.referencia_snapshot).toEqual({
      tipo: 'TRASLADO', codigo: 'H360-30', nombre_ser_querido: 'Luis', contrato: 'C-3', destino_sede_id: null, destino: 'Cementerio Central',
    });
  });

  test('opción: obligatoria si el motivo tiene opciones y debe ser una de ellas', async () => {
    const { r } = resolutor();
    for (const [opcion, message] of [[null, 'Elige una opción'], ['Entierro', 'La opción no es válida']]) {
      expect(await errorDe(() => r.resolver(propio({ motivo_id: 7, opcion })))).toMatchObject({ statusCode: 422, motivo: 'VALIDACION', message });
    }
    const { columnas } = await r.resolver(propio({ motivo_id: 7, opcion: 'Cremación', referencia_texto: 'Firulais' }));
    expect(columnas).toMatchObject({ opcion: 'Cremación', referencia_texto: 'Firulais' });
  });

  test('opción: un motivo sin opciones la ignora', async () => {
    const { r } = resolutor();
    const { columnas } = await r.resolver(propio({ opcion: 'Cremación' }));
    expect(columnas.opcion).toBeNull();
  });

  test('exequia: vigente y con snapshot', async () => {
    const { r } = resolutor();
    expect(await errorDe(() => r.resolver(propio({ motivo_id: 3, exequia_id: 21 })))).toMatchObject({ message: 'La exequia no existe o ya terminó' });
    const { columnas } = await r.resolver(propio({ motivo_id: 3, exequia_id: 20 }));
    expect(columnas.referencia_snapshot).toEqual({
      tipo: 'EXEQUIA', codigo: 'H360-10', nombre_ser_querido: 'María', fecha: '2026-10-30', hora: '10:00', tipo_exequia: 'Misa',
    });
  });

  test('proveedor: empresa, nombre y documento obligatorios; texto obligatorio; sin kilometraje', async () => {
    const { r } = resolutor();
    const proveedor = (datos) => ({ tipo: 'PROVEEDOR', sentido: 'INGRESO', datos: { motivo_id: 4, referencia_texto: 'Repuestos', ...datos } });
    expect(await errorDe(() => r.resolver(proveedor({ empresa: 'X', conductor_nombre: 'Ana' })))).toMatchObject({
      statusCode: 422, message: 'Escribe la empresa, el nombre y el documento del conductor',
    });
    expect(await errorDe(() => r.resolver(proveedor({ referencia_texto: null, empresa: 'X', conductor_nombre: 'Ana', conductor_documento: '1' })))).toMatchObject({
      message: 'Escribe la referencia',
    });
    const { columnas } = await r.resolver(proveedor({ empresa: 'X', conductor_nombre: 'Ana', conductor_documento: '1', kilometraje: 5, conductor_usuario: 'jperez' }));
    expect(columnas).toMatchObject({
      referencia_texto: 'Repuestos', empresa: 'X', conductor_nombre: 'Ana', conductor_documento: '1',
      conductor_usuario: null, conductor_otro: false, kilometraje: null,
    });
  });

  test('conductor "otro" exige nombre', async () => {
    const { r, conductores } = resolutor();
    expect(await errorDe(() => r.resolver(propio({ conductor_usuario: null, conductor_otro: true })))).toMatchObject({ message: 'Escribe el nombre del conductor' });
    const { columnas } = await r.resolver(propio({ conductor_usuario: null, conductor_otro: true, conductor_nombre: 'Pedro' }));
    expect(columnas).toMatchObject({ conductor_usuario: null, conductor_nombre: 'Pedro', conductor_otro: true });
    expect(conductores.buscar).not.toHaveBeenCalled();
  });

  test('conductor fuera de la lista: 422 si la lista está completa; aceptado si el AD no respondió', async () => {
    expect(await errorDe(() => resolutor().r.resolver(propio({ conductor_usuario: 'nadie', conductor_nombre: 'Nadie' })))).toMatchObject({
      statusCode: 422, message: 'El conductor no está en la lista. Elige "otro" y escribe el nombre.',
    });
    expect(await errorDe(() => resolutor().r.resolver(propio({ conductor_usuario: null })))).toMatchObject({ message: 'Selecciona el conductor' });
    const { r } = resolutor({ listaCompleta: false });
    expect(await errorDe(() => r.resolver(propio({ conductor_usuario: 'nadie' })))).toMatchObject({
      statusCode: 422, message: 'No se pudo verificar el conductor. Escribe su nombre o elige "otro".',
    });
    const { columnas } = await r.resolver(propio({ conductor_usuario: 'nadie', conductor_nombre: 'Nadie N' }));
    expect(columnas).toMatchObject({ conductor_usuario: 'nadie', conductor_nombre: 'Nadie N', conductor_otro: false });
  });

  test('conservar copia referencia y conductor sin consultar H360 ni el AD', async () => {
    const { r, h360, conductores } = resolutor();
    const datos = {
      motivo_id: 2, asistencia_id: 11, exequia_id: null, referencia_texto: null, referencia_snapshot: { codigo: 'VIEJA' },
      conductor_usuario: 'retirado', conductor_nombre: 'Retirado', conductor_documento: null, conductor_otro: false, empresa: null,
      kilometraje: 7, observaciones: null, opcion: 'Vieja', conductores_adicionales: [{ conductor_usuario: 'viejo', conductor_nombre: 'Viejo', conductor_documento: null, conductor_otro: false }],
    };
    const { columnas } = await r.resolver({ tipo: 'PROPIO', sentido: 'SALIDA', datos, conservar: { referencia: true, conductor: true } });
    expect(columnas.conductores_adicionales).toEqual([{ conductor_usuario: 'viejo', conductor_nombre: 'Viejo', conductor_documento: null, conductor_otro: false }]);
    expect(columnas).toMatchObject({ opcion: 'Vieja', asistencia_id: 11, referencia_snapshot: { codigo: 'VIEJA' }, conductor_usuario: 'retirado', kilometraje: 7 });
    expect(h360.obtenerAsistenciaVigente).not.toHaveBeenCalled();
    expect(conductores.buscar).not.toHaveBeenCalled();
  });
});

test('porSerQuerido: una fila por Ser Querido, cada una con su asistencia y un snapshot sin la lista', () => {
  const columnas = {
    motivo_id: 1, asistencia_id: 1, kilometraje: 5,
    referencia_snapshot: { tipo: 'ASISTENCIA', codigo: 'A', asistencias: [{ id: 1, codigo: 'A', nombre_ser_querido: 'Ana', contrato: 'C1' }, { id: 2, codigo: 'B', nombre_ser_querido: 'Luis', contrato: 'C2' }] },
  };
  expect(porSerQuerido(columnas)).toEqual([
    { motivo_id: 1, asistencia_id: 1, kilometraje: 5, referencia_snapshot: { tipo: 'ASISTENCIA', codigo: 'A', nombre_ser_querido: 'Ana', contrato: 'C1' } },
    { motivo_id: 1, asistencia_id: 2, kilometraje: 5, referencia_snapshot: { tipo: 'ASISTENCIA', codigo: 'B', nombre_ser_querido: 'Luis', contrato: 'C2' } },
  ]);
  const suelta = { asistencia_id: 1, referencia_snapshot: { tipo: 'ASISTENCIA', codigo: 'A' } };
  expect(porSerQuerido(suelta)).toEqual([suelta]);
  expect(porSerQuerido({ referencia_snapshot: null })).toEqual([{ referencia_snapshot: null }]);
});

test('porSerQuerido en un traslado: cada fila conserva el destino', () => {
  const columnas = {
    asistencia_id: 30,
    referencia_snapshot: {
      tipo: 'TRASLADO', codigo: 'H360-30', nombre_ser_querido: 'Luis', contrato: 'C-3', destino_sede_id: 2, destino: 'Sede Norte',
      asistencias: [{ id: 30, codigo: 'H360-30', nombre_ser_querido: 'Luis', contrato: 'C-3' }, { id: 31, codigo: 'H360-31', nombre_ser_querido: 'Rosa', contrato: 'C-4' }],
    },
  };
  expect(porSerQuerido(columnas).map((c) => [c.asistencia_id, c.referencia_snapshot])).toEqual([
    [30, { tipo: 'TRASLADO', codigo: 'H360-30', nombre_ser_querido: 'Luis', contrato: 'C-3', destino_sede_id: 2, destino: 'Sede Norte' }],
    [31, { tipo: 'TRASLADO', codigo: 'H360-31', nombre_ser_querido: 'Rosa', contrato: 'C-4', destino_sede_id: 2, destino: 'Sede Norte' }],
  ]);
});
