/**
 * sv/utils/estadosNoFinales.js
 * Subconsulta de los estados de gestión que no son finales: los clientes que
 * aún requieren gestión. Las agendas cuentan y listan solo esos (spec 2026-12-22).
 * Uso: { prosp_estado_id: { [Op.in]: estadosNoFinales() } }
 */
const { literal } = require('sequelize');

function estadosNoFinales() {
  return literal('(SELECT estado_id FROM sv_cfg_estados_gestion WHERE estado_es_final = 0)');
}

module.exports = { estadosNoFinales };
