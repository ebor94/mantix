/**
 * sv/services/cambiosDatos.service.js
 * Registro de cambios en los datos de personas y prospectos (sv_crm_cambios_datos,
 * migración 030). Lo usan personas.service y prospectos.service dentro de la
 * transacción del cambio: si el registro falla, el cambio tampoco queda.
 */
const { SvCambioDato } = require('../models');

// Vacío, null y undefined cuentan igual; números y fechas se comparan como texto.
function comoTexto(valor) {
  return valor === undefined || valor === null ? '' : String(valor);
}

/**
 * Escribe una fila por cada campo de `campos` cuyo valor difiere entre `antes` y
 * `despues`. Devuelve cuántas filas escribió (0 = no hubo cambios, no escribe).
 */
async function registrarCambios({ entidad, entidadId, usrId, campos, antes, despues, transaction }) {
  const filas = [];
  for (const campo of campos) {
    const a = comoTexto(antes[campo]);
    const d = comoTexto(despues[campo]);
    if (a === d) continue;
    filas.push({
      cd_entidad: entidad,
      cd_entidad_id: entidadId,
      cd_campo: campo,
      cd_antes: a || null,
      cd_despues: d || null,
      cd_usr_id: usrId
    });
  }
  if (filas.length) await SvCambioDato.bulkCreate(filas, { transaction });
  return filas.length;
}

/**
 * Productos de interés como texto para el registro: códigos ordenados, separados
 * por ', ', y el principal con '*' al final. No modifica la lista recibida.
 *   [{ codigo: 'PRE-SOL-01', principal: false }, { codigo: 'PRE-CRT', principal: true }] → 'PRE-CRT*, PRE-SOL-01'
 */
function textoProductos(lista) {
  return [...lista]
    .sort((x, y) => (x.codigo < y.codigo ? -1 : x.codigo > y.codigo ? 1 : 0))
    .map(({ codigo, principal }) => `${codigo}${principal ? '*' : ''}`)
    .join(', ');
}

module.exports = { registrarCambios, textoProductos };
