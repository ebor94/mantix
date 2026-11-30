// sv/models/CambioDato.js — sv_crm_cambios_datos (migración 030)
module.exports = (sequelize, DataTypes) => {
  const CambioDato = sequelize.define('SvCambioDato', {
    cd_id:         { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    cd_entidad:    { type: DataTypes.STRING(10), allowNull: false },   // persona, prospecto
    cd_entidad_id: { type: DataTypes.INTEGER, allowNull: false },      // persona_id o prosp_id
    cd_campo:      { type: DataTypes.STRING(40), allowNull: false },   // columna, o 'productos'
    cd_antes:      { type: DataTypes.TEXT },
    cd_despues:    { type: DataTypes.TEXT },
    cd_usr_id:     { type: DataTypes.INTEGER, allowNull: false }
  }, {
    tableName: 'sv_crm_cambios_datos',
    freezeTableName: true,
    timestamps: true,
    createdAt: 'cd_created_at',
    updatedAt: false
  });

  CambioDato.associate = (models) => {
    CambioDato.belongsTo(models.SvUsuario, { as: 'usuario', foreignKey: 'cd_usr_id' });
  };
  return CambioDato;
};
