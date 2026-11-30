/**
 * Registro de cambios en los datos (sv_crm_cambios_datos). Sin base de datos:
 * el modelo se simula con jest.mock.
 */
jest.mock('../src/sv/models', () => ({ SvCambioDato: { bulkCreate: jest.fn() } }));

const { DataTypes } = require('sequelize');
const { SvCambioDato } = require('../src/sv/models');
const { registrarCambios, textoProductos } = require('../src/sv/services/cambiosDatos.service');

const t = { id: 'tx' };
beforeEach(() => jest.resetAllMocks());

describe('modelo SvCambioDato', () => {
  test('tabla, columnas, obligatorios y sin updatedAt', () => {
    let r = null;
    require('../src/sv/models/CambioDato')({ define: (nombre, attrs, opts) => { r = { nombre, attrs, opts }; return {}; } }, DataTypes);
    expect(r.nombre).toBe('SvCambioDato');
    expect(r.opts.tableName).toBe('sv_crm_cambios_datos');
    expect(r.opts.createdAt).toBe('cd_created_at');
    expect(r.opts.updatedAt).toBe(false);
    expect(Object.keys(r.attrs)).toEqual(['cd_id', 'cd_entidad', 'cd_entidad_id', 'cd_campo', 'cd_antes', 'cd_despues', 'cd_usr_id']);
    for (const k of ['cd_entidad', 'cd_entidad_id', 'cd_campo', 'cd_usr_id']) expect(r.attrs[k].allowNull).toBe(false);
    expect(r.attrs.cd_antes.type.key).toBe('TEXT');
    expect(r.attrs.cd_despues.type.key).toBe('TEXT');
  });
});

describe('registrarCambios', () => {
  const base = { entidad: 'persona', entidadId: 5, usrId: 10, transaction: t };

  test('una fila por campo cambiado, con el usuario y en la transacción', async () => {
    const n = await registrarCambios({
      ...base,
      campos: ['persona_nombre', 'persona_barrio', 'persona_ciudad'],
      antes:   { persona_nombre: 'ANA',       persona_barrio: 'Centro', persona_ciudad: 'Cucuta' },
      despues: { persona_nombre: 'ANA MARIA', persona_barrio: 'Centro', persona_ciudad: 'Cucuta' }
    });
    expect(n).toBe(1);
    expect(SvCambioDato.bulkCreate).toHaveBeenCalledWith([
      { cd_entidad: 'persona', cd_entidad_id: 5, cd_campo: 'persona_nombre', cd_antes: 'ANA', cd_despues: 'ANA MARIA', cd_usr_id: 10 }
    ], { transaction: t });
  });

  test('vacío, null y undefined cuentan igual: sin filas ni escritura', async () => {
    const n = await registrarCambios({
      ...base, campos: ['a', 'b', 'c'],
      antes: { a: null, b: '', c: undefined }, despues: { a: '', b: null }
    });
    expect(n).toBe(0);
    expect(SvCambioDato.bulkCreate).not.toHaveBeenCalled();
  });

  test('de vacío a valor guarda cd_antes null; de valor a vacío, cd_despues null', async () => {
    await registrarCambios({ ...base, campos: ['a', 'b'], antes: { a: null, b: 'x' }, despues: { a: 'y', b: '' } });
    const filas = SvCambioDato.bulkCreate.mock.calls[0][0];
    expect(filas.map((f) => [f.cd_campo, f.cd_antes, f.cd_despues])).toEqual([['a', null, 'y'], ['b', 'x', null]]);
  });

  test('el mismo valor como número y como texto no es cambio', async () => {
    const n = await registrarCambios({ ...base, campos: ['p'], antes: { p: 3 }, despues: { p: '3' } });
    expect(n).toBe(0);
  });

  test('solo mira los campos pedidos', async () => {
    const n = await registrarCambios({ ...base, campos: ['a'], antes: { a: 1, z: 1 }, despues: { a: 1, z: 2 } });
    expect(n).toBe(0);
  });

  test('si falla la escritura, propaga el error', async () => {
    SvCambioDato.bulkCreate.mockRejectedValue(new Error('db caída'));
    await expect(registrarCambios({ ...base, campos: ['a'], antes: { a: 1 }, despues: { a: 2 } })).rejects.toThrow('db caída');
  });
});

describe('textoProductos', () => {
  test('códigos ordenados, separados por coma y el principal con *', () => {
    expect(textoProductos([
      { codigo: 'PRE-SOL-01', principal: false },
      { codigo: 'PRE-CRT', principal: true }
    ])).toBe('PRE-CRT*, PRE-SOL-01');
  });

  test('lista vacía → texto vacío', () => {
    expect(textoProductos([])).toBe('');
  });

  test('no cambia la lista recibida', () => {
    const lista = [{ codigo: 'B', principal: false }, { codigo: 'A', principal: false }];
    textoProductos(lista);
    expect(lista.map((x) => x.codigo)).toEqual(['B', 'A']);
  });
});
