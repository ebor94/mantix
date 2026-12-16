/**
 * Número de orden de parque del cliente (spec 2026-12-16): columna, modelo y
 * validación al editar. Modelos simulados: nunca toca la base.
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
const express = require('express');
const request = require('supertest');
const { DataTypes } = require('sequelize');
const { prospectos: v } = require('../src/sv/validations/crm.validation');
const { validate } = require('../src/sv/middleware/validate');
const { escuchar, cerrarTodos } = require('./helpers/servidorLocal');

afterEach(cerrarTodos);

describe('columna y modelo', () => {
  test('la migración 034 agrega la columna al final de la tabla, solo si no existe', () => {
    const sql = fs.readFileSync(path.join(__dirname, '../src/sv/migrations/034_prospecto_orden_parque.sql'), 'utf8');
    expect(sql).toMatch(/TABLE_NAME = 'sv_crm_prospectos'/);
    expect(sql).toMatch(/COLUMN_NAME = 'prosp_orden_parque'/);
    expect(sql).toMatch(/'ALTER TABLE sv_crm_prospectos ADD COLUMN prosp_orden_parque VARCHAR\(20\) NULL'/);
    expect(sql).not.toMatch(/\bAFTER\b/);
    expect(sql).toMatch(/PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;/);
  });

  test('el modelo tiene prosp_orden_parque como VARCHAR(20)', () => {
    let attrs = null;
    const modelo = { belongsTo: jest.fn(), hasMany: jest.fn(), hasOne: jest.fn() };
    require('../src/sv/models/Prospecto')({ define: (_n, a) => { attrs = a; return modelo; } }, DataTypes);
    expect(attrs.prosp_orden_parque.type.toString()).toBe('VARCHAR(20)');
  });
});

describe('validación al editar', () => {
  const validar = (schema, datos) => schema.validate(datos, { abortEarly: false, stripUnknown: true });

  test.each([['024132', '024132'], [' 024132 ', '024132'], ['24132', '24132'], ['', ''], [null, null]])(
    'acepta %p y queda %p (el cero no se toca)', (valor, queda) => {
      const u = validar(v.update, { prosp_orden_parque: valor });
      expect(u.error).toBeUndefined();
      expect(u.value.prosp_orden_parque).toBe(queda);
    });

  test.each([['024 132'], ['X'.repeat(21)], [24132]])('rechaza %p', (valor) => {
    expect(validar(v.update, { prosp_orden_parque: valor }).error).toBeDefined();
  });

  test('crear un cliente no recibe el número de orden de parque', () => {
    const BASE = { prosp_area_id: 1, prosp_grupo_id: 1, prosp_persona_id: 5, prosp_estado_id: 1 };
    const c = validar(v.create, { ...BASE, prosp_orden_parque: '024132' });
    expect(c.error).toBeUndefined();
    expect(c.value).not.toHaveProperty('prosp_orden_parque');
  });

  test('PUT con un número con espacios por dentro o largo responde 422; uno válido pasa recortado', async () => {
    const a = express();
    a.use(express.json());
    a.put('/x', validate(v.update), (req, res) => res.json(req.body));
    const servidor = await escuchar(a);

    const espacios = await request(servidor).put('/x').send({ prosp_orden_parque: '024 132' });
    expect(espacios.status).toBe(422);
    const largo = await request(servidor).put('/x').send({ prosp_orden_parque: 'X'.repeat(21) });
    expect(largo.status).toBe(422);
    const bueno = await request(servidor).put('/x').send({ prosp_orden_parque: ' 024132 ' });
    expect(bueno.status).toBe(200);
    expect(bueno.body).toEqual({ prosp_orden_parque: '024132' });
  });
});
