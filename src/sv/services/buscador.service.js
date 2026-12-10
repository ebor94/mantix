/**
 * sv/services/buscador.service.js
 * Búsqueda global cross-entidad (personas, prospectos) respetando scope.
 * Los prospectos se buscan por nombre y teléfono y, si lo escrito puede ser un
 * número de orden (contrato) y tiene un dígito, también por
 * prosp_orden_servicio: la orden exacta va primero, luego nombre y teléfono
 * y al final las órdenes parciales (spec 2026-12-09). Empresas y casos se
 * sumarán en Fases 2 y 4.
 */
const { Op, fn, col } = require('sequelize');
const { SvPersona, SvProspecto, SvEstado, SvUsuario } = require('../models');
const { normalizar } = require('../utils/telefono');
const { ordenServicioValida } = require('../utils/ordenServicio');
const { buildScopeWhere } = require('./prospectos.service');

const TIENE_DIGITO = /\d/;

// El número de orden que se busca, o null si lo escrito no puede serlo: sin
// dígitos, con espacios por dentro o de más de 20 caracteres.
function ordenBuscada(q) {
  return TIENE_DIGITO.test(q) ? ordenServicioValida(q) : null;
}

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
    order: [[fn('LENGTH', col('SvProspecto.prosp_orden_servicio')), 'ASC'], ['prosp_id', 'DESC']],
    limit
  });
}

// Une las listas en ese orden, sin repetir prosp_id, hasta limit.
function unir(listas, limit) {
  const vistos = new Set();
  const lista = [];
  for (const p of listas.flat()) {
    if (vistos.has(p.prosp_id)) continue;
    vistos.add(p.prosp_id);
    lista.push(p);
  }
  return lista.slice(0, limit);
}

// La orden exacta va primero, luego nombre y teléfono, y al final las órdenes
// que solo contienen lo escrito, para que no tapen al cliente que se busca por
// teléfono. Se compara sin distinguir mayúsculas, como el LIKE de MySQL.
function ordenar(orden, deOrden, deNombre, limit) {
  if (!orden) return unir([deNombre], limit);
  const exacta = (p) => String(p.prosp_orden_servicio).toLowerCase() === orden.toLowerCase();
  return unir([deOrden.filter(exacta), deNombre, deOrden.filter((p) => !exacta(p))], limit);
}

async function buscar({ q, scope, limit = 5 }) {
  if (!q || q.length < 2) return { personas: [], prospectos: [], empresas: [], casos: [] };

  const term = `%${q}%`;
  const norm = normalizar(q) || q;
  const termNorm = `%${norm}%`;
  const orden = ordenBuscada(q);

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

  return { personas, prospectos: ordenar(orden, prospectosOrden, prospectosNombre, limit), empresas: [], casos: [] };
}

module.exports = { buscar };
