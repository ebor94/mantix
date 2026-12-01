// src/porteria/services/vehiculoProveedorH360.js
// Un carro de proveedor que está en la flota de H360 (propietario = PROVEEDOR) entra a Portería como proveedor
// de asistencias, con la empresa que tiene en H360. Se presenta con la forma de un vehículo del catálogo de
// proveedores (id del catálogo si también está allí; si no, null: no se copia al catálogo).
const TIPO_PROVEEDOR_H360 = 'PROVEEDOR_ASISTENCIA';

function comoExterno(deH360, delCatalogo) {
  return {
    id: delCatalogo ? delCatalogo.id : null,
    placa: deH360.placa,
    tipo: TIPO_PROVEEDOR_H360,
    empresa: deH360.empresa,
    descripcion: [deH360.marca, deH360.modelo].filter(Boolean).join(' ') || null,
    origen: 'H360',
  };
}

module.exports = { comoExterno, TIPO_PROVEEDOR_H360 };
