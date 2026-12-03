// npm run velitas:dev — solo el módulo Velitas, contra el MySQL de pruebas (npm run velitas:db:test),
// para desarrollar el frontend (dia-velitas) sin levantar todo Mantix. Nunca usar en producción.
// Base propia (no la de las pruebas de integración, que se borra en cada corrida).
process.env.DB_NAME = process.env.DB_NAME || 'velitas_dev_test';
// La misma versión de la autorización que trae el frontend (dia-velitas/src/contenido/politica.js).
process.env.VELITAS_VERSION_POLITICA = process.env.VELITAS_VERSION_POLITICA || '2026-12-velitas-v1';
require('../testing/env');
process.env.VELITAS_ORIGENES = process.env.VELITAS_ORIGENES || 'http://localhost:5174';
const path = require('path');
const express = require('express');
const cors = require('cors');
const mysql = require('mysql2/promise');
const { leerEntorno } = require('../config/entorno');
const { crearBdDePrueba } = require('../testing/bd');
const { aplicarMigraciones } = require('../scripts/migrador');
const { crearRouterVelitas } = require('../routes');
const { montarParsersVelitas } = require('../middleware/parsers');

const PUERTO = Number(process.env.PUERTO) || 3021;

async function main() {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST, port: Number(process.env.DB_PORT), user: process.env.DB_USER,
    password: process.env.DB_PASSWORD, multipleStatements: true,
  });
  await conn.query(`CREATE DATABASE IF NOT EXISTS \`${process.env.DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  await conn.query(`USE \`${process.env.DB_NAME}\``);
  await aplicarMigraciones(conn);
  await conn.end();

  process.env.VELITAS_FOTOS_PATH = process.env.VELITAS_FOTOS_PATH || path.join('datos', 'velitas-dev', 'fotos');
  const entorno = leerEntorno();
  if (!entorno.ok) throw new Error(entorno.motivo);
  const app = express();
  app.use(cors({ origin: entorno.config.origenes }));
  montarParsersVelitas(app);
  app.use('/api/velitas/v1', crearRouterVelitas({ bd: crearBdDePrueba(), obtenerConfig: () => leerEntorno().config }));
  app.listen(PUERTO, () => console.log(`velitas:dev en http://localhost:${PUERTO}/api/velitas/v1 (fotos en ${entorno.config.fotosPath})`));
}

main().catch((err) => {
  console.error('velitas:dev falló:', err.message);
  process.exitCode = 1;
});
