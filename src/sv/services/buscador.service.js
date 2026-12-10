/**
 * sv/services/buscador.service.js
 * Búsqueda global cross-entidad (personas, prospectos) respetando scope.
 * Los prospectos se buscan por nombre y teléfono y, si lo escrito puede ser un
 * número de orden (contrato), también por prosp_orden_servicio; esos van
 * primero (spec 2026-12-09). Empresas y casos se sumarán en Fases 2 y 4.
 */
const { Op, fn, col } = require('sequelize');
const { SvPersona, SvProspecto, SvEstado, SvUsuario } = require('../models');
const { normalizar } = require('../utils/telefono');
const { ordenServicioValida } = require('../utils/ordenServicio');
const { buildScopeWhere } = require('./prospectos.service');

// Persona, estado y asesor de cada prospecto encontrado.
function incluir(persona) {
  return [
    { model: SvPersona, as: 'persona', required: true, ...persona },
    { model: SvEstado, as: 'estado' },
    { model: SvUsuario, as: 'asesor', attributes: ['usr_id', 'usr_nombre', 'usr_apellido'] }
  ];
}

// Prospectos cuyo número de orden contiene lo escrito. El número exacto es la
// coincidencia más corta, así que sale primero.
function porOrden(orden, scope, limit) {
  return SvProspecto.findAll({
    where: { ...buildScopeWhere(scope), prosp_orden_servicio: { [Op.like]: `%${orden}%` } },
    include: incluir(),
    order: [[fn('LENGTH', col('prosp_orden_servicio')), 'ASC'], ['prosp_id', 'DESC']],
    limit
  });
}

// Primero los encontrados por orden y luego los demás, sin repetir, hasta limit.
function unir(primero, despues, limit) {
  const vistos = new Set();
  const lista = [];
  for (const p of [...primero, ...despues]) {
    if (vistos.has(p.prosp_id)) continue;
    vistos.add(p.prosp_id);
    lista.push(p);
  }
  return lista.slice(0, limit);
}

async function buscar({ q, scope, limit = 5 }) {
  if (!q || q.length < 2) return { personas: [], prospectos: [], empresas: [], casos: [] };

  const term = `%${q}%`;
  const norm = normalizar(q) || q;
  const termNorm = `%${norm}%`;
  const orden = ordenServicioValida(q);

  const [personas, prospectosOrden, prospectosNombre] = await Promise.all([
    SvPersona.findAll({
      where: {
        [Op.or]: [
          { persona_nombre:        { [Op.like]: term } },
          { persona_apellido:      { [Op.like]: term } },
          { persona_telefono_norm: { [Op.like]: termNorm } },
          { persona_email:         { [Op.like]: term } },
          { persona_documento_num: { [Op.like]: term } }
        ]
      },
      limit
    }),

    orden ? porOrden(orden, scope, limit) : [],

    SvProspecto.findAll({
      where: buildScopeWhere(scope),
      include: incluir({
        where: {
          [Op.or]: [
            { persona_nombre:        { [Op.like]: term } },
            { persona_apellido:      { [Op.like]: term } },
            { persona_telefono_norm: { [Op.like]: termNorm } }
          ]
        }
      }),
      limit
    })
  ]);

  return { personas, prospectos: unir(prospectosOrden, prospectosNombre, limit), empresas: [], casos: [] };
}

module.exports = { buscar };
