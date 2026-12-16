// ============================================
// src/models/EnvioMasivoCarnet.js
// Cabecera de un envío masivo de carnets por WhatsApp (carga desde Excel).
// ============================================

module.exports = (sequelize, DataTypes) => {
  const EnvioMasivoCarnet = sequelize.define('EnvioMasivoCarnet', {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    creadoPor: { type: DataTypes.INTEGER, allowNull: true, field: 'creado_por' },
    nombreArchivo: { type: DataTypes.STRING(255), allowNull: true, field: 'nombre_archivo' },
    total: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    enviados: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    fallidos: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    estado: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'EN_PROCESO' }
  }, {
    tableName: 'envio_masivo_carnet',
    timestamps: true,
    createdAt: 'created_at',
    updatedAt: 'updated_at'
  });

  EnvioMasivoCarnet.associate = (models) => {
    EnvioMasivoCarnet.hasMany(models.EnvioMasivoCarnetItem, {
      as: 'items',
      foreignKey: 'envioId'
    });
  };

  return EnvioMasivoCarnet;
};
