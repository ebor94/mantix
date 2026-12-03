/**
 * Motivo de no compra y día de pago (spec 2026-12-03): migración 033, modelos,
 * constantes y validación. No toca la base.
 */
const fs = require('fs');
const path = require('path');
const { DataTypes } = require('sequelize');
const crm = require('../src/sv/validations/crm.validation');
const salas = require('../src/sv/validations/salas.validation');
const ventas = require('../src/sv/validations/ventas.validation');
const { MOTIVOS_NO_COMPRA, MOTIVO_OTRO, ESTADO_DESCARTADO } = require('../src/sv/utils/motivosNoCompra');

const valor = (schema, body) => schema.validate(body, { abortEarly: false, stripUnknown: true });
const ITEM = { prod_id: 1, cantidad: 1, precio_unitario: 8770000 };
const CLAVE = 'abcdefgh-1';

function atributos(factory) {
  let attrs = null;
  const modelo = { belongsTo: jest.fn(), hasMany: jest.fn(), hasOne: jest.fn(), beforeUpdate: jest.fn(), beforeDestroy: jest.fn() };
  factory({ define: (_n, a) => { attrs = a; return modelo; } }, DataTypes);
  return attrs;
}

describe('constantes', () => {
  test('los cinco motivos del spec, con Otro al final, y el código del estado Descartado', () => {
    expect(MOTIVOS_NO_COMPRA).toEqual(['SITUACION_ECONOMICA', 'TRASLADO_RESTOS', 'COMPRA_EN_EL_MOMENTO', 'PROBLEMAS_FAMILIARES', 'OTRO']);
    expect(MOTIVO_OTRO).toBe('OTRO');
    expect(ESTADO_DESCARTADO).toBe('DESCARTADO');
  });
});

describe('migración 033', () => {
  const sql = fs.readFileSync(path.join(__dirname, '../src/sv/migrations/033_motivo_no_compra_dia_pago.sql'), 'utf8');

  test.each([
    ['sv_crm_gestiones', 'gest_motivo_no_compra', 'VARCHAR(30) NULL'],
    ['sv_crm_prospectos', 'prosp_motivo_no_compra', 'VARCHAR(30) NULL'],
    ['sv_crm_prospectos', 'prosp_dia_pago', 'TINYINT UNSIGNED NULL']
  ])('agrega %s.%s solo si no existe', (tabla, columna, tipo) => {
    expect(sql).toContain(`AND TABLE_NAME = '${tabla}'`);
    expect(sql).toContain(`AND COLUMN_NAME = '${columna}'`);
    expect(sql).toContain(`'ALTER TABLE ${tabla} ADD COLUMN ${columna} ${tipo}'`);
  });

  test('cada columna se agrega con su sentencia preparada', () => {
    expect(sql.match(/PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;/g)).toHaveLength(3);
  });
});

describe('modelos', () => {
  test('SvGestion guarda el motivo como VARCHAR(30)', () => {
    expect(atributos(require('../src/sv/models/Gestion')).gest_motivo_no_compra.type.toString()).toBe('VARCHAR(30)');
  });

  test('SvProspecto guarda el motivo actual y el día de pago', () => {
    const attrs = atributos(require('../src/sv/models/Prospecto'));
    expect(attrs.prosp_motivo_no_compra.type.toString()).toBe('VARCHAR(30)');
    expect(attrs.prosp_dia_pago.type.toString()).toBe('TINYINT UNSIGNED');
  });
});

describe('validación', () => {
  test.each(MOTIVOS_NO_COMPRA)('la gestión y la visita en sala aceptan %s', (m) => {
    expect(valor(crm.gestiones.create, { gest_prosp_id: 5, gest_motivo_no_compra: m }).value.gest_motivo_no_compra).toBe(m);
    expect(valor(salas.visita, { gest_resultado_id: 3, gest_motivo_no_compra: m }).value.gest_motivo_no_compra).toBe(m);
  });

  test('sin motivo o con null siguen válidas', () => {
    expect(valor(crm.gestiones.create, { gest_prosp_id: 5 }).error).toBeUndefined();
    expect(valor(crm.gestiones.create, { gest_prosp_id: 5, gest_motivo_no_compra: null }).error).toBeUndefined();
    expect(valor(salas.visita, { gest_resultado_id: 3, gest_motivo_no_compra: null }).error).toBeUndefined();
  });

  test.each([['otro código', 'CARO'], ['vacío', ''], ['en minúsculas', 'otro'], ['número', 1]])('rechazan un motivo %s', (_n, m) => {
    const g = valor(crm.gestiones.create, { gest_prosp_id: 5, gest_motivo_no_compra: m });
    const s = valor(salas.visita, { gest_resultado_id: 3, gest_motivo_no_compra: m });
    expect(g.error.details.map((d) => d.path.join('.'))).toEqual(['gest_motivo_no_compra']);
    expect(s.error.details.map((d) => d.path.join('.'))).toEqual(['gest_motivo_no_compra']);
  });

  test.each([1, 15, 31])('la venta acepta el día %p', (dia) => {
    const { error, value } = valor(ventas.venta, { clave: CLAVE, items: [ITEM], dia_pago: dia });
    expect(error).toBeUndefined();
    expect(value.dia_pago).toBe(dia);
  });

  test('la venta sin día pasa la validación: lo exige registrarAlCerrar con su aviso', () => {
    expect(valor(ventas.venta, { clave: CLAVE, items: [ITEM] }).error).toBeUndefined();
  });

  test.each([[0], [32], [15.5], [null], ['quince']])('la venta rechaza el día %p', (dia) => {
    const { error } = valor(ventas.venta, { clave: CLAVE, items: [ITEM], dia_pago: dia });
    expect(error.details.map((d) => d.path.join('.'))).toEqual(['dia_pago']);
  });

  test('editar el cliente acepta el día de 1 a 31 o null', () => {
    expect(valor(crm.prospectos.update, { prosp_dia_pago: 15 }).value.prosp_dia_pago).toBe(15);
    expect(valor(crm.prospectos.update, { prosp_dia_pago: null }).value.prosp_dia_pago).toBeNull();
    for (const dia of [0, 32, 2.5, 'quince']) {
      expect(valor(crm.prospectos.update, { prosp_dia_pago: dia }).error).toBeDefined();
    }
  });
});
