const { DataTypes } = require('sequelize');

// Ejecuta la factory del modelo con un sequelize falso, sin abrir conexión a la base.
function cargar(factory) {
  let attrs = null;
  let opts = null;
  const modelo = { beforeUpdate: jest.fn(), beforeDestroy: jest.fn(), belongsTo: jest.fn(), hasOne: jest.fn() };
  const fakeSequelize = { define: (_nombre, a, o) => { attrs = a; opts = o; return modelo; } };
  factory(fakeSequelize, DataTypes);
  return { attrs, opts, modelo };
}

describe('modelo de la firma de la gestión', () => {
  test('SvGestionFirma apunta a sv_crm_gestiones_firmas con la gestión como llave', () => {
    const { attrs, opts } = cargar(require('../src/sv/models/GestionFirma'));
    expect(opts.tableName).toBe('sv_crm_gestiones_firmas');
    expect(attrs.gf_gest_id.primaryKey).toBe(true);
    expect(attrs.gf_gest_id.type.key).toBe('BIGINT');
    expect(attrs.gf_imagen.allowNull).toBe(false);
    expect(attrs.gf_nombre.allowNull).toBe(false);
    expect(attrs.gf_nombre.type.options.length).toBe(150);
    expect(opts.createdAt).toBe('gf_created_at');
    expect(opts.updatedAt).toBe(false);
  });

  test('la firma es inmutable, como la gestión', () => {
    const { modelo } = cargar(require('../src/sv/models/GestionFirma'));
    expect(modelo.beforeUpdate).toHaveBeenCalled();
    expect(modelo.beforeDestroy).toHaveBeenCalled();
    expect(() => modelo.beforeUpdate.mock.calls[0][0]()).toThrow();
    expect(() => modelo.beforeDestroy.mock.calls[0][0]()).toThrow();
  });

  test('la gestión tiene una firma con alias firma', () => {
    const { modelo } = cargar(require('../src/sv/models/Gestion'));
    const models = { SvProspecto: {}, SvUsuario: {}, SvResultado: {}, SvEstado: {}, SvGestionFirma: { nombre: 'firma' } };
    modelo.associate(models);
    expect(modelo.hasOne).toHaveBeenCalledWith(models.SvGestionFirma, { as: 'firma', foreignKey: 'gf_gest_id' });
  });

  test('la migración 031 crea la tabla con la llave foránea a la gestión', () => {
    const sql = require('fs').readFileSync(require('path').join(__dirname, '../src/sv/migrations/031_gestiones_firmas.sql'), 'utf8');
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS sv_crm_gestiones_firmas/);
    expect(sql).toMatch(/gf_gest_id\s+BIGINT\s+NOT NULL PRIMARY KEY/);
    expect(sql).toMatch(/gf_imagen\s+MEDIUMTEXT\s+NOT NULL/);
    expect(sql).toMatch(/gf_nombre\s+VARCHAR\(150\)\s+NOT NULL/);
    expect(sql).toMatch(/FOREIGN KEY \(gf_gest_id\) REFERENCES sv_crm_gestiones\(gest_id\)/);
  });
});
