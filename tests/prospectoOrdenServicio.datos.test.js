/**
 * Número de orden (contrato) del prospecto (spec 2026-12-01): columna, modelo,
 * validación y creación. Modelos simulados: nunca toca la base.
 */
jest.mock('../src/sv/models', () => ({
  sequelize: { transaction: jest.fn() },
  SvProspecto: { create: jest.fn(), findByPk: jest.fn() },
  SvProspectoProducto: { create: jest.fn(), findAll: jest.fn(), destroy: jest.fn() },
  SvProducto: { findAll: jest.fn() },
  SvCambioDato: { bulkCreate: jest.fn() },
  SvEstado: { findByPk: jest.fn() },
  SvPersona: {}, SvUsuario: {}, SvFuente: {}, SvPunto: {},
  SvLista: {}, SvGestion: {}, SvResultado: {}, SvEmpresa: {}
}));
jest.mock('../src/sv/services/ventas.service', () => ({ areaRegistraVentas: jest.fn() }));

const fs = require('fs');
const path = require('path');
const { DataTypes } = require('sequelize');
const M = require('../src/sv/models');
const prospectos = require('../src/sv/services/prospectos.service');
const { prospectos: v } = require('../src/sv/validations/crm.validation');
const { MAX_ORDEN_SERVICIO, ordenServicioValida } = require('../src/sv/utils/ordenServicio');

const t = { commit: jest.fn(), rollback: jest.fn() };

beforeEach(() => {
  jest.resetAllMocks();
  M.sequelize.transaction.mockResolvedValue(t);
  M.SvProspecto.create.mockResolvedValue({ prosp_id: 900 });
  M.SvProspecto.findByPk.mockResolvedValue({ prosp_id: 900 });
  M.SvProspectoProducto.findAll.mockResolvedValue([]);
  M.SvProducto.findAll.mockResolvedValue([]);
  M.SvEstado.findByPk.mockResolvedValue({ estado_es_ganado: 0 });
});

describe('ordenServicioValida', () => {
  test('el largo máximo es el de orden_servicio en el ERP', () => {
    expect(MAX_ORDEN_SERVICIO).toBe(20);
  });

  test.each([
    ['42662', '42662'], ['  C-9 ', 'C-9'], ['X'.repeat(20), 'X'.repeat(20)]
  ])('%p → %p', (valor, limpio) => {
    expect(ordenServicioValida(valor)).toBe(limpio);
  });

  test.each([[null], [undefined], [''], ['   '], ['42 662'], ['X'.repeat(21)]])('%p no sirve → null', (valor) => {
    expect(ordenServicioValida(valor)).toBeNull();
  });
});

describe('columna y modelo', () => {
  test('la migración 032 agrega la columna solo si no existe', () => {
    const sql = fs.readFileSync(path.join(__dirname, '../src/sv/migrations/032_prospecto_orden_servicio.sql'), 'utf8');
    expect(sql).toMatch(/TABLE_NAME = 'sv_crm_prospectos'/);
    expect(sql).toMatch(/COLUMN_NAME = 'prosp_orden_servicio'/);
    expect(sql).toMatch(/ADD COLUMN prosp_orden_servicio VARCHAR\(20\) NULL AFTER prosp_sap_contrato_id/);
    expect(sql).toMatch(/PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;/);
  });

  test('el modelo tiene prosp_orden_servicio como VARCHAR(20)', () => {
    let attrs = null;
    const modelo = { belongsTo: jest.fn(), hasMany: jest.fn(), hasOne: jest.fn() };
    require('../src/sv/models/Prospecto')({ define: (_n, a) => { attrs = a; return modelo; } }, DataTypes);
    expect(attrs.prosp_orden_servicio.type.toString()).toBe('VARCHAR(20)');
  });
});

describe('validación', () => {
  const BASE = { prosp_area_id: 1, prosp_grupo_id: 1, prosp_persona_id: 5, prosp_estado_id: 1 };
  const validar = (schema, datos) => schema.validate(datos, { abortEarly: false, stripUnknown: true });

  test.each([['42662', '42662'], [' 42662 ', '42662'], ['', ''], [null, null]])(
    'acepta %p al crear y al editar', (valor, queda) => {
      const c = validar(v.create, { ...BASE, prosp_orden_servicio: valor });
      const u = validar(v.update, { prosp_orden_servicio: valor });
      expect(c.error).toBeUndefined();
      expect(c.value.prosp_orden_servicio).toBe(queda);
      expect(u.error).toBeUndefined();
      expect(u.value.prosp_orden_servicio).toBe(queda);
    });

  test.each([['42 662'], ['X'.repeat(21)], [42662]])('rechaza %p al crear y al editar', (valor) => {
    expect(validar(v.create, { ...BASE, prosp_orden_servicio: valor }).error).toBeDefined();
    expect(validar(v.update, { prosp_orden_servicio: valor }).error).toBeDefined();
  });
});

describe('crear', () => {
  const BASE = { prosp_area_id: 1, prosp_grupo_id: 1, prosp_persona_id: 5, prosp_estado_id: 1 };

  test('guarda el número de orden', async () => {
    await prospectos.crear({ ...BASE, prosp_orden_servicio: '42662' }, 7);
    expect(M.SvProspecto.create.mock.calls[0][0].prosp_orden_servicio).toBe('42662');
  });

  test.each([[''], [null], [undefined]])('sin número (%p) guarda null', async (valor) => {
    await prospectos.crear({ ...BASE, prosp_orden_servicio: valor }, 7);
    expect(M.SvProspecto.create.mock.calls[0][0].prosp_orden_servicio).toBeNull();
  });
});
