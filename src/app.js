const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const compression = require('compression');
const rateLimit = require('express-rate-limit');
const swaggerUi = require('swagger-ui-express');
const swaggerSpec = require('./config/swagger');
const errorHandler = require('./middleware/errorHandler');
const errorHandler2 = require('./middleware/errorHandlers');
const routes = require('./routes');
const path = require('path');
const fs = require('fs');

const app = express();

// El servidor corre detrás de un proxy inverso (nginx) que envía X-Forwarded-For
app.set('trust proxy', 1);

// ✅ Crear carpeta de uploads FUERA de src
// Si app.js está en /src, entonces __dirname es /src
// Necesitamos subir un nivel con ../
const uploadsPath = path.join(__dirname, '../uploads/evidencias');
if (!fs.existsSync(uploadsPath)) {
  fs.mkdirSync(uploadsPath, { recursive: true });
  console.log('✅ Carpeta uploads/evidencias creada en:', uploadsPath);
}
const pdfsPath = path.join(__dirname, '../uploads/pdfs');
if (!fs.existsSync(pdfsPath)) {
  fs.mkdirSync(pdfsPath, { recursive: true });
  console.log('✅ Carpeta uploads/pdfs creada');
}
// ============================================
// CORS
// ============================================
// Allowlist de orígenes: se lee de CORS_ORIGIN (separado por comas). Si no
// está seteada, se usa como default el dominio de producción más localhost
// para desarrollo.
const DEFAULT_CORS_ORIGINS = ['https://losolivoscucuta.com', 'http://localhost:5173'];
const corsOrigins = (process.env.CORS_ORIGIN || '')
  .split(',')
  .map((origen) => origen.trim())
  .filter(Boolean);
const allowedOrigins = corsOrigins.length > 0 ? corsOrigins : DEFAULT_CORS_ORIGINS;

const corsOptions = {
  origin(origin, callback) {
    // Sin header Origin (curl, Postman, health checks server-a-server): permitir.
    if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
    return callback(new Error('Origen no permitido por CORS'));
  },
  credentials: false,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
  exposedHeaders: ['Content-Type', 'Content-Disposition']
};

app.use(cors(corsOptions));

app.options('*', cors(corsOptions));

// ============================================
// HELMET
// ============================================
app.use(helmet({
  crossOriginEmbedderPolicy: false,
  crossOriginOpenerPolicy: false,  // Deshabilitar esta política
  crossOriginResourcePolicy: { policy: "cross-origin" },
  contentSecurityPolicy: false,  // Deshabilitar CSP completamente para Swagger
}));
// ============================================
// Rate limiting
// ============================================
const limiter = rateLimit({
  windowMs: (process.env.RATE_LIMIT_WINDOW || 15) * 60 * 1000,
  max: process.env.RATE_LIMIT_MAX_REQUESTS || 1000,
  message: 'Demasiadas solicitudes desde esta IP, intenta de nuevo más tarde.',
  // TRIKIPELUDOS: todo el evento comparte IP pública; el módulo aplica sus propios límites.
  // October Big Day: el evento también comparte Wi-Fi; el módulo aplica su propio límite en el POST.
  // Portería: las casetas de una sede pueden compartir IP; el módulo aplica su propio límite en el login.
  // Agenda de Masajes: toda una sede sale por una IP; el módulo limita por usuario (y por cuenta en el login).
  // Duelo Animal: los operadores móviles comparten IP entre muchos inscritos; el módulo aplica sus propios límites.
  // Noche de Velitas: los operadores móviles comparten IP; el módulo aplica sus propios límites.
  // Horno INCOL: varios operadores de planta salen por la misma IP; el módulo aplica su propio límite en el login.
  skip: (req) => req.originalUrl.startsWith('/api/trk/') || req.originalUrl.startsWith('/api/bigday/')
    || req.originalUrl.startsWith('/api/porteria/') || req.originalUrl.startsWith('/api/masajes/')
    || req.originalUrl.startsWith('/api/duelo/') || req.originalUrl.startsWith('/api/horno/')
    || req.originalUrl.startsWith('/api/velitas/')
});
app.use('/api/', limiter);

// ============================================
// Body Parsers
// ============================================
// October Big Day: parser propio de 10 KB ANTES de los globales (body-parser no re-parsea un cuerpo ya leído)
app.use('/api/bigday', express.json({ limit: '10kb' }));
app.use('/api/bigday', express.urlencoded({ limit: '10kb', extended: false })); // tampoco urlencoded llega al límite de 10 MB
// Agenda de Masajes: parsers de 10 KB + sus errores (413 / JSON inválido) con el contrato del módulo
require('./masajes/middleware/parsers').montarParsersMasajes(app);
// Duelo Animal: parsers de 10 KB + sus errores (413 / JSON inválido) con el contrato del módulo
require('./duelo/middleware/parsers').montarParsersDuelo(app);
// Noche de Velitas: parsers de 10 KB + sus errores con el contrato del módulo
require('./velitas/middleware/parsers').montarParsersVelitas(app);
// Mantix evidencias: upload de archivos en base64 puede llegar a ~55 MB (25 MB binario x 2 archivos + overhead base64)
app.use(/^\/api\/mantenimientos\/\d+\/upload-evidencias$/, express.json({ limit: '60mb' }));
// Mantix rutinas: pre-ejecución pública puede traer fotos y firma en base64 (hasta 10 fotos x ~1.5MB cada una + firma)
app.use(/^\/api\/public\/rutina\/[a-f0-9]+$/, express.json({ limit: '60mb' }));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
// TRIKIPELUDOS: errores del body parser en /api/trk/* con el contrato TRK (solo maneja errores)
app.use('/api/trk', require('./trk/middleware/errorHandler').trkErrorHandler);
// October Big Day: errores del parser (413 / JSON inválido) en /api/bigday/* en JSON y español
app.use('/api/bigday', require('./bigday/middleware/errorHandler').bigdayErrorHandler);
// Portería: errores del body parser en /api/porteria/* con el contrato del módulo
app.use('/api/porteria', require('./porteria/middleware/errorHandler').porteriaErrorHandler);
// Horno INCOL: errores del body parser en /api/horno/* con el contrato del módulo
app.use('/api/horno', require('./horno/middleware/errorHandler').hornoErrorHandler);
app.use(compression());

// ============================================
// Logging
// ============================================
if (process.env.NODE_ENV === 'development') {
  app.use(morgan('dev'));
}

// ============================================
// Archivos estáticos - ✅ SUBIR UN NIVEL ../uploads
// ============================================
const encabezadosEstaticos = (req, res, next) => {
  console.log('📁 Solicitud de archivo estático:', req.url);
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  res.setHeader('Access-Control-Allow-Origin', '*');
  next();
};
// TRIKIPELUDOS: las fotos viven en TRK_FOTOS_PATH (puede estar fuera de ../uploads); nombres UUID inmutables
app.use('/uploads/trk/fotos', encabezadosEstaticos,
  express.static(require('./trk/services/fotos.service').dirFotos(), { maxAge: '7d', immutable: true }));
app.use('/uploads', encabezadosEstaticos, express.static(path.join(__dirname, '../uploads'))); // ✅ ../uploads

// ============================================
// Documentación Swagger
// ============================================
app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec));

// ============================================
// Health check
// ============================================
app.get('/health', (req, res) => {
  res.json({ 
    status: 'OK', 
    timestamp: new Date().toISOString(),
    uptime: process.uptime()
  });
});

// ============================================
// Test endpoint para uploads
// ============================================
app.get('/test-uploads', (req, res) => {
  const uploadsDir = path.join(__dirname, '../uploads/evidencias'); // ✅ ../uploads
  
  try {
    const files = fs.readdirSync(uploadsDir);
    res.json({
      success: true,
      uploadsPath: uploadsDir,
      files: files.map(f => ({
        nombre: f,
        url: `http://localhost:3020/uploads/evidencias/${f}`
      }))
    });
  } catch (error) {
    res.json({
      success: false,
      error: error.message,
      uploadsPath: uploadsDir
    });
  }
});
app.use('/uploads/pdfs', express.static(path.join(__dirname, '../uploads/pdfs')));
// ============================================
// Rutas principales
// ============================================
app.use('/api', routes);

// ============================================
// Ruta 404
// ============================================
app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: 'Ruta no encontrada'
  });
});

// ============================================
// Middleware de manejo de errores
// ============================================
app.use(errorHandler);
app.use(errorHandler2);


module.exports = app;