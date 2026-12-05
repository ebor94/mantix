const { Router } = require('express');
const rateLimit = require('express-rate-limit');
const controller = require('../controllers/afiliado.controller');
const dashboardAfiliacionesController = require('../controllers/dashboardAfiliaciones.controller');
const empresarialCtrl = require('../controllers/empresarialRegistro.controller');
const nominaCtrl = require('../controllers/empresaNomina.controller');
const validate = require('../middleware/validate');
const upload = require('../middleware/upload');
const { auth, requirePermiso, softAuth } = require('../middleware/auth');
const { strictRateLimit, invitacionRateLimit } = require('../middleware/strictRateLimit');
const { createAfiliadoSchema } = require('../validations/afiliado.validation');

const router = Router();

// Middleware: si la petición viene como multipart/form-data (con archivo),
// el JSON llega en el campo 'data' como string — se parsea y reemplaza req.body
// para que el middleware de validación lo procese normalmente.
function parseMultipartJson(req, res, next) {
  if (req.body && typeof req.body.data === 'string') {
    try {
      req.body = JSON.parse(req.body.data);
    } catch (_) {
      return res.status(400).json({
        success: false,
        message: 'El campo data no contiene un JSON válido'
      });
    }
  }
  next();
}

// Campos de archivo aceptados: soporte de pago, cédula y documentos por beneficiario
// Se admiten hasta 10 documentos de beneficiarios (beneficiario_doc_0 … beneficiario_doc_9)
const beneficiariosDocFields = Array.from({ length: 10 }, (_, i) => ({
  name: `beneficiario_doc_${i}`,
  maxCount: 1
}))

// Segundo archivo por beneficiario (reverso de la cédula)
const beneficiariosDocReversoFields = Array.from({ length: 10 }, (_, i) => ({
  name: `beneficiario_doc_reverso_${i}`,
  maxCount: 1
}))

const uploadFields = upload.fields([
  { name: 'soporte',              maxCount: 1 },
  { name: 'cedulaFrontal',        maxCount: 1 },
  { name: 'cedulaReverso',        maxCount: 1 },
  { name: 'contratoCompetencia',  maxCount: 10 },
  ...beneficiariosDocFields,
  ...beneficiariosDocReversoFields
]);

// ── POST /afiliados/veolia — registro público sin autenticación (Veolia) ───
router.post(
  '/veolia',
  uploadFields,
  parseMultipartJson,
  validate(createAfiliadoSchema),
  controller.createPublico
);

// ── POST /afiliados/convenio/:slug — registro público de un convenio ───────
// Sin autenticación, igual que Veolia. El convenio se identifica por la URL y
// nunca por el cuerpo, así el cliente no puede cambiarse de convenio con un
// payload manipulado. Debe ir ANTES de la ruta /:id.
router.post(
  '/convenio/:slug',
  uploadFields,
  parseMultipartJson,
  validate(createAfiliadoSchema),
  controller.createPublicoConvenio
);

// ── Públicas (sin sesión) del canal empresarial por slug ───────────────────
// No hay un limiter público importable en este archivo (afiliado.routes.js
// no define uno propio: /veolia y /convenio/:slug no llevan rate limiter).
// Se define aquí una instancia igual a `limitePublico` de
// src/routes/convenio.routes.js (mismos límites: 120 req / 5 min por IP),
// porque estos endpoints tienen la misma naturaleza que los de convenio —
// un GET que revela configuración pública y un POST de cotización que
// ejecuta el motor de pricing en cada llamada. Deben ir ANTES de /:id.
const limitePublicoEmpresa = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Demasiadas solicitudes. Intente de nuevo en unos minutos.'
  }
});

router.get('/publico/empresa/:slug', limitePublicoEmpresa, controller.getPublicoEmpresa);
router.post('/publico/empresa/:slug/cotizar', limitePublicoEmpresa, controller.cotizarPublicoEmpresa);
router.post('/publico/empresa/:slug/registrar', limitePublicoEmpresa, validate(createAfiliadoSchema), controller.createPublicoEmpresa);
router.post('/publico/interesados/:slug', limitePublicoEmpresa, nominaCtrl.crearInteresado);

// ── POST /afiliados/convenio/invitacion/:token — autoafiliación por invitación ─
// Sin autenticación, igual que /convenio/:slug. El convenio y la identidad del
// titular se resuelven desde el token (invitacionService.resolverToken), no
// desde el body ni la URL — así el cliente no puede autoafiliar a otra
// persona ni cambiarse de convenio con un payload manipulado. Debe ir ANTES
// de la ruta /:id (Task 4).
//
// Rate limiter de invitaciones (invitacionRateLimit, mismo de GET
// /convenios/invitacion/:token — Fix 4 de la ronda de revisión): este
// endpoint NO puede compartir el budget estricto de login/OTP
// (strictRateLimit, 10 req/15min) porque el flujo de autoafiliación por
// convenio está diseñado para uso masivo desde una sola IP corporativa
// (muchos empleados detrás del mismo NAT de oficina, en la misma ventana de
// tiempo) — compartir el budget bloquearía tanto nuevos registros como
// logins/OTP no relacionados desde esa misma IP tras solo un puñado de
// autoafiliaciones. Sigue siendo un límite real (ver
// src/middleware/strictRateLimit.js), solo que calibrado para ese volumen.
// Se coloca ANTES del resto de la cadena de middlewares, igual que en las
// demás rutas rate-limited de este archivo.
router.post(
  '/convenio/invitacion/:token',
  invitacionRateLimit,
  uploadFields,
  parseMultipartJson,
  validate(createAfiliadoSchema),
  controller.createPublicoConvenioInvitacion
);

// ── POST /afiliados — solo ASESOR_AFILIACIONES y ADMIN pueden crear ────────
router.post(
  '/',
  auth,
  requirePermiso('afiliaciones', 'crear'),
  uploadFields,
  parseMultipartJson,
  validate(createAfiliadoSchema),
  controller.create
);

// ── Rutas OTP consulta pública ─────────────────────────────────────────────
// ⚠️ TODAS las rutas /consulta/* y rutas fijas deben ir ANTES de /:id
router.post('/consulta/solicitar-otp', strictRateLimit, softAuth, controller.solicitarOtp);
router.post('/consulta/verificar-otp', strictRateLimit, softAuth, controller.verificarOtp);

// ── GET /afiliados/consulta/:numerodocumento — consulta pública por documento ─
router.get('/consulta/:numerodocumento', softAuth, controller.consultarPorDocumento);

// ── GET /afiliados/buscar/:numeroDocumento — búsqueda interna para asesor ─
// (devuelve 200 con data=null si no hay coincidencias, en vez de 404)
router.get('/buscar/:numeroDocumento', auth, controller.buscarPorDocumento);

// ── GET /afiliados — acceso ADMIN (super_admin) para ver todos ─────────────
router.get('/', auth, controller.getAll);

// ── GET /afiliados/pendientes — asesor ve propias, aprobador/admin ve todas ─
//    La lógica de filtrado se hace en el servicio según permisos del usuario
router.get('/pendientes', auth, controller.getPendientes);

// ── GET /afiliados/rechazados — ídem ──────────────────────────────────────
router.get('/rechazados', auth, controller.getRechazados);

// ── GET /afiliados/anulados — afiliaciones anuladas (tab "Anulados" + retoma) ──
router.get('/anulados', auth, controller.getAnulados);

// ── GET /afiliados/aprobados — reporte de aprobadas (solo aprobador/admin) ─
//    Filtrable por rango de fecha de registro: ?desde=YYYY-MM-DD&hasta=YYYY-MM-DD
router.get('/aprobados', auth, requirePermiso('afiliaciones', 'aprobar'), controller.getAprobados);

// ── POST /afiliados/:id/reenviar-firma — reenviar correo de firma a demanda ─
//    El controlador valida que sea el asesor dueño o super_admin.
router.post('/:id/reenviar-firma', auth, controller.reenviarFirma);

// ── POST /afiliados/:id/validar-firma — dispara validación de firma Adobe a demanda ─
//    El controlador valida que sea el asesor dueño o super_admin.
router.post('/:id/validar-firma', auth, controller.validarFirma);

// ── POST /afiliados/:id/reenviar-carnets-mascotas — reenvía los carnés de mascota ─
//    por WhatsApp (afiliación aprobada). El controlador valida dueño/super_admin.
router.post('/:id/reenviar-carnets-mascotas', auth, controller.reenviarCarnetsMascotas);

// ── GET /afiliados/mis-del-dia — afiliaciones del asesor del día (todos los estados) ─
router.get('/mis-del-dia',
  auth,
  requirePermiso('afiliaciones', 'ver_propias'),
  controller.getMisDelDia
);

// ── POST /afiliados/legalizar — marcar lote como legalizado con número de planilla ─
router.post('/legalizar',
  auth,
  requirePermiso('afiliaciones', 'legalizar'),
  controller.legalizarAfiliaciones
);

// ── POST /afiliados/liquidacion-pdf — descarga PDF con totales agregados ─
// Solo lectura: el servicio valida ownership + estado APROBADO
router.post('/liquidacion-pdf',
  auth,
  requirePermiso('afiliaciones', 'ver_propias'),
  controller.liquidacionPdf
);

// ── POST /afiliados/liquidacion-pdf-admin — descarga SIN marcar (solo admin) ─
router.post('/liquidacion-pdf-admin',
  auth,
  requirePermiso('afiliaciones', 'ver_todas'),
  controller.liquidacionPdfAdmin
);

// ── GET /afiliados/veolia-unidades — listado público de unidades de negocio ──
router.get('/veolia-unidades', controller.getVeoliaUnidades);

// ── GET /afiliados/por-hash/:hash — carga pública de afiliación via hash cifrado ─
router.get('/por-hash/:hash', softAuth, controller.getByHash);

// ── GET /afiliados/:id/plano-excel — descarga plano de póliza en Excel ────────
router.get('/:id/plano-excel',
  auth,
  requirePermiso('afiliaciones', 'aprobar'),
  controller.planoExcel
);

// ── GET /afiliados/:id/carnet — PNG del carné digital (validación de diseño) ──
router.get('/:id/carnet',
  auth,
  requirePermiso('afiliaciones', 'aprobar'),
  controller.carnet
);

// ── GET /afiliados/:id/carnet-mascota — PNG del carné de mascota (preview) ────
//     ?i=0 índice de la mascota. No envía WhatsApp.
router.get('/:id/carnet-mascota',
  auth,
  requirePermiso('afiliaciones', 'aprobar'),
  controller.carnetMascota
);

// ── GET /afiliados/:id/trazabilidad — historial de auditoría del afiliado ─────
router.get('/:id/trazabilidad', auth, controller.getTrazabilidad);

// ── GET /afiliados/dashboard — indicadores agregados (auth; scope en servicio) ─
router.get('/dashboard/empresas', auth, dashboardAfiliacionesController.empresas);
router.get('/dashboard/asesores', auth, dashboardAfiliacionesController.asesores);
router.get('/dashboard', auth, dashboardAfiliacionesController.dashboard);

// ── GET /afiliados/empresas-canal?q= — autocompletar empresas por nombre ────
//    Debe ir ANTES de /empresa-canal/:nit y de /:id.
router.get('/empresas-canal',
  auth,
  requirePermiso('afiliaciones', 'crear'),
  empresarialCtrl.buscarPorNombre
);

// ── GET /afiliados/empresa-canal/:nit — canal empresarial: empresa + planes ─
//    Debe ir ANTES de /:id para no colisionar con el catch-all genérico.
router.get('/empresa-canal/:nit',
  auth,
  requirePermiso('afiliaciones', 'crear'),
  empresarialCtrl.buscarEmpresa
);

// ── POST /afiliados/cotizar-empresarial — canal empresarial: cotización ────
router.post('/cotizar-empresarial',
  auth,
  requirePermiso('afiliaciones', 'crear'),
  empresarialCtrl.cotizar
);

// ── GET /afiliados/nomina-empresa/:empresaId/:cedula — precarga por cédula ─
//    Debe ir ANTES de /:id para no colisionar con el catch-all genérico.
router.get('/nomina-empresa/:empresaId/:cedula',
  auth,
  requirePermiso('afiliaciones', 'crear'),
  nominaCtrl.buscar
);

// ── Nómina de empresa: listar e importar (autenticadas) ────────────────────
//    Un solo segmento / sufijo /importar: no colisionan con /:empresaId/:cedula.
router.get('/nomina-empresa/:empresaId',
  auth,
  requirePermiso('afiliaciones', 'crear'),
  nominaCtrl.listar
);
router.post('/nomina-empresa/:empresaId/importar',
  auth,
  requirePermiso('afiliaciones', 'crear'),
  nominaCtrl.importar
);

// ── GET /afiliados/:id — autenticado; el servicio/controller valida pertenencia
router.get('/:id', auth, controller.getById);

// ── POST /:id/aprobar — solo APROBADOR_AFILIACIONES y ADMIN ───────────────
router.post('/:id/aprobar',
  auth,
  requirePermiso('afiliaciones', 'aprobar'),
  controller.aprobar
);

// ── POST /:id/rechazar — solo APROBADOR_AFILIACIONES y ADMIN ──────────────
router.post('/:id/rechazar',
  auth,
  requirePermiso('afiliaciones', 'rechazar'),
  controller.rechazar
);

// ── POST /:id/rechazar-parcial — inactiva beneficiarios; afiliado sigue pendiente
router.post('/:id/rechazar-parcial',
  auth,
  requirePermiso('afiliaciones', 'rechazar'),
  controller.rechazarParcial
);

// ── POST /:id/anular — anula una afiliación ya aprobada (cualquier aprobador) ─
router.post('/:id/anular',
  auth,
  requirePermiso('afiliaciones', 'aprobar'),
  controller.anular
);

// ── POST /:id/desistir — el cliente desiste de una afiliación pendiente ──────
router.post('/:id/desistir',
  auth,
  requirePermiso('afiliaciones', 'aprobar'),
  controller.desistir
);

// ── POST /:id/regenerar-certificado — re-emite el certificado (aprobador/admin) ─
router.post('/:id/regenerar-certificado',
  auth,
  requirePermiso('afiliaciones', 'aprobar'),
  controller.regenerarCertificado
);

// ── PUT /:id/actualizar-beneficiarios — actualización pública de beneficiarios ─
router.put('/:id/actualizar-beneficiarios',
  softAuth,
  controller.actualizarBeneficiariosConsulta
);

// ── PUT /:id/datos-contacto — edición de datos de contacto (pública con OTP previo) ─
router.put('/:id/datos-contacto', softAuth, controller.actualizarDatosContacto);

// ── POST /:id/solicitar-otp-reenvio — OTP para confirmar reenvío (público via hash) ─
router.post('/:id/solicitar-otp-reenvio', strictRateLimit, softAuth, controller.solicitarOtpReenvio);

// ── PUT /:id/reenviar — público via hash cifrado; OTP es el control de acceso ─
router.put(
  '/:id/reenviar',
  softAuth,
  uploadFields,
  parseMultipartJson,
  validate(createAfiliadoSchema),
  controller.reenviar
);

module.exports = router;
