// Valores por defecto para las pruebas de integración de Velitas. No pisa variables ya definidas.
const DEFAULTS = {
  DB_HOST: '127.0.0.1',
  DB_PORT: '3311',
  DB_NAME: 'velitas_test',
  DB_USER: 'root',
  DB_PASSWORD: 'velitas_test',
  VELITAS_PANEL_USUARIO: 'panel',
  VELITAS_PANEL_CLAVE: 'clave-de-prueba',
  VELITAS_JWT_SECRET: 'secreto-de-prueba-velitas-0123456789abcdef',
  VELITAS_VERSION_POLITICA: 'v-prueba',
  LOG_LEVEL: 'error',
};

for (const [clave, valor] of Object.entries(DEFAULTS)) {
  if (!process.env[clave]) process.env[clave] = valor;
}

module.exports = DEFAULTS;
