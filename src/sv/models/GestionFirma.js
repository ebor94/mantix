// sv/models/GestionFirma.js — sv_crm_gestiones_firmas (migración 031)
// Firma del cliente como constancia de una visita presencial. Inmutable, como la gestión.
module.exports = (sequelize, DataTypes) => {
  const GestionFirma = sequelize.define('SvGestionFirma', {
    gf_gest_id: { type: DataTypes.BIGINT, primaryKey: true },
    gf_imagen:  { type: DataTypes.TEXT('medium'), allowNull: false },   // PNG como data URL
    gf_nombre:  { type: DataTypes.STRING(150), allowNull: false }       // quien firmó
  }, {
    tableName: 'sv_crm_gestiones_firmas',
    freezeTableName: true,
    timestamps: true,
    createdAt: 'gf_created_at',
    updatedAt: false
  });

  GestionFirma.beforeUpdate(() => {
    throw new Error('Las firmas son INMUTABLES: no pueden cambiarse.');
  });
  GestionFirma.beforeDestroy(() => {
    throw new Error('Las firmas son INMUTABLES: no pueden eliminarse.');
  });

  GestionFirma.associate = (models) => {
    GestionFirma.belongsTo(models.SvGestion, { as: 'gestion', foreignKey: 'gf_gest_id' });
  };
  return GestionFirma;
};
