require('dotenv').config();
const http = require('http');
const app = require('./src/app');
const { sequelize } = require('./src/models');
const logger = require('./src/utils/logger');
const cronService = require('./src/services/cronService');

const PORT = process.env.PORT || 3020;

// Verificar conexión a la base de datos
sequelize.authenticate()
  .then(() => {
    logger.info('✅ Conexión a la base de datos establecida correctamente');
    
    // Sincronizar modelos (solo en desarrollo)
   // if (process.env.NODE_ENV === 'development') {
      return sequelize.sync({ alter: false });
    //}
  })
  .then(() => {
    // Iniciar tareas programadas
    cronService.start();
    logger.info('✅ Tareas programadas iniciadas');

    // SerVentas: cron snapshot diario (placeholder Fase 0)
    require('./src/sv/jobs/snapshotDiario.job').start();

    // SerVentas: cron tracking GPS (Fase 7 - cierre nocturno + purga 90d)
    require('./src/sv/jobs/tracking.job').start();

    // SerVentas: cron renovaciones B2B (Fase 8 - crear renovaciones próximas + marcar vencidos)
    require('./src/sv/jobs/renovaciones.job').start();

    // SP-3: cron cleanup OTPs (limpiar expirados > 24h cada hora)
    require('./src/sv/jobs/otpCleanup.job').start();

    // H360: cron desinfecciones (00:05 BOG — vencer programaciones, inhabilitar
    // vehiculos por vencimiento y mandar un solo aviso al espacio de operaciones)
    require('./src/h360/jobs/desinfecciones.job').start();

    // Agenda de Masajes: outbox y recordatorios. Solo con MSJ_JOBS_ENABLED=true (en UNA instancia de pm2).
    require('./src/masajes/jobs').start();

    // Envío masivo de carnets por WhatsApp (solo con CARNET_MASIVO_ENABLED=true en UNA instancia).
    require('./src/jobs/envioMasivoCarnet.job').start();

    // Iniciar servidor
    // Servidor HTTP explícito: Mantix + Socket.IO de TRIKIPELUDOS (namespace /trk)
    const server = http.createServer(app);
    try {
      require('./src/trk/sockets').attach(server);
    } catch (e) {
      // Un fallo de TRIKIPELUDOS no debe impedir que Mantix arranque (queda sin tiempo real TRK).
      logger.error('❌ TRIKIPELUDOS: no se pudo iniciar Socket.IO (/trk)', e);
    }
    server.listen(PORT, () => {
      logger.info(`🚀 Servidor Mantix corriendo en puerto ${PORT}`);
      logger.info(`📚 Documentación API: http://${process.env.DB_HOST}:${PORT}/api-docs`);
      logger.info(`🌍 Ambiente: ${process.env.NODE_ENV}`);
    });
  })
  .catch(err => {
    logger.error('❌ Error al iniciar el servidor:', err);
    process.exit(1);
  });

// Manejo de errores no capturados
process.on('unhandledRejection', (err) => {
  logger.error('❌ Unhandled Rejection:', err);
  process.exit(1);
});

process.on('uncaughtException', (err) => {
  logger.error('❌ Uncaught Exception:', err);
  process.exit(1);
});