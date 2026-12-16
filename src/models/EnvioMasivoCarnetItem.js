// ============================================
// src/models/EnvioMasivoCarnetItem.js
// Fila (destinatario) de un envío masivo de carnets.
// ============================================

module.exports = (sequelize, DataTypes) => {
  const EnvioMasivoCarnetItem = sequelize.define('EnvioMasivoCarnetItem', {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    envioId: { type: DataTypes.INTEGER, allowNull: false, field: 'envio_id' },
    fila: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    numeroDocumento: { type: DataTypes.STRING(30), allowNull: true, field: 'numero_documento' },
    primerNombre: { type: DataTypes.STRING(100), allowNull: true, field: 'primer_nombre' },
    segundoNombre: { type: DataTypes.STRING(100), allowNull: true, field: 'segundo_nombre' },
    primerApellido: { type: DataTypes.STRING(100), allowNull: true, field: 'primer_apellido' },
    segundoApellido: { type: DataTypes.STRING(100), allowNull: true, field: 'segundo_apellido' },
    nombreEmpresa: { type: DataTypes.STRING(150), allowNull: true, field: 'nombre_empresa' },
    vigenciaDesde: { type: DataTypes.DATEONLY, allowNull: true, field: 'vigencia_desde' },
    vigenciaHasta: { type: DataTypes.DATEONLY, allowNull: true, field: 'vigencia_hasta' },
    celular: { type: DataTypes.STRING(30), allowNull: true },
    estado: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'PENDIENTE' },
    carnetUrl: { type: DataTypes.STRING(255), allowNull: true, field: 'carnet_url' },
    error: { type: DataTypes.TEXT, allowNull: true },
    enviadoAt: { type: DataTypes.DATE, allowNull: true, field: 'enviado_at' }
  }, {
    tableName: 'envio_masivo_carnet_item',
    timestamps: true,
    createdAt: 'created_at',
    updatedAt: 'updated_at'
  });

  EnvioMasivoCarnetItem.associate = (models) => {
    EnvioMasivoCarnetItem.belongsTo(models.EnvioMasivoCarnet, {
      as: 'envio',
      foreignKey: 'envioId'
    });
  };

  return EnvioMasivoCarnetItem;
};
