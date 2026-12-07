// App Express mínima con el router de Velitas y dependencias falsas (jest.fn), reemplazables por prueba.
const express = require('express');
const { crearRouterVelitas } = require('../routes');

const ORIGEN = 'https://losolivoscucuta.com';
const CONFIG = Object.freeze({
  abiertas: true,
  versionPolitica: 'v-prueba',
  origenes: [ORIGEN],
  fotosPath: '/tmp/velitas-no-usado',
  panel: { usuario: 'panel', clave: 'clave-de-prueba' },
  jwtSecret: 'secreto-de-prueba-velitas-0123456789abcdef',
  jwtExpires: '12h',
  maxPorDocumento: 5,
  limiteRegistros: 30,
});

function crearAppPrueba(deps = {}, { config = CONFIG } = {}) {
  const todas = {
    bd: {},
    obtenerConfig: () => config,
    repo: {
      listar: jest.fn(async () => ({ registros: [], totales: { pendiente: 0, aprobada: 0, rechazada: 0 } })),
      cambiarEstado: jest.fn(async () => true),
      guardarEncuadre: jest.fn(async () => true),
      reemplazarFoto: jest.fn(async () => true),
      fotoPorId: jest.fn(async () => null),
      aprobadasParaPantalla: jest.fn(async () => []),
      recuerdoPorToken: jest.fn(async () => null),
    },
    fotos: { ruta: jest.fn(() => null) },
    servicio: {
      registrar: jest.fn(async () => ({ id: 1 })),
    },
    correo: { enviarRecordatorio: jest.fn(async () => ({ enviado: true, error: null })) },
    componer: jest.fn(async () => Buffer.from('recuerdo')),
    ...deps,
  };
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json());
  app.use('/api/velitas/v1', crearRouterVelitas(todas));
  return { app, deps: todas };
}

module.exports = { crearAppPrueba, CONFIG, ORIGEN };
