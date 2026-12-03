// Pruebas de integración de Velitas contra MySQL de prueba (npm run velitas:db:test).
module.exports = {
  testEnvironment: 'node',
  testMatch: ['<rootDir>/src/velitas/**/*.int.test.js'],
  setupFiles: ['<rootDir>/src/velitas/testing/env.js'],
  globalSetup: '<rootDir>/src/velitas/testing/globalSetup.js',
  testTimeout: 30000,
};
