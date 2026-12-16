// ============================================
// src/routes/index.js - Router Principal
// ============================================
const express = require('express');
const router = express.Router();

// Importar rutas
const authRoutes = require('./authRoutes');
const usuariosRoutes = require('./usuariosRoutes');
const rolesRoutes = require('./rolesRoutes');
const sedesRoutes = require('./sedesRoutes');
const equiposRoutes = require('./equiposRoutes');
const mantenimientosRoutes = require('./mantenimientosRoutes');
const solicitudesRoutes = require('./solicitudesRoutes');
const dashboardRoutes = require('./dashboardRoutes');
const reportesRoutes = require('./reportesRoutes');
const estadoRoutes = require('./estadoRoutes');
const categoriaMantenimientoRoutes = require('./categoriaMantenimientoRoutes');
const planActividadRoutes = require('./planActividadRoutes');
const periodicidadRoutes = require('./periodicidadRoutes');
const programarMantenimientosRoutes = require('./programarMantenimientosRoutes');
const ejecucionChecklistRoutes = require('./ejecucionChecklistRoutes');
const ejecucionMaterialRoutes = require('./ejecucionMaterialRoutes');
const ejecucionEvidenciaRoutes = require('./ejecucionEvidenciaRoutes');
const planMantenimientoRoutes = require('./planMantenimientoRoutes');
const notificacionesRoutes = require('./notificacionesRoutes'); 
const proveedoresRoutes = require('./proveedoresRoutes');
const tipoMantenimientoRoutes = require('./tipoMantenimientoRoutes');
const mantenimientoNovedadesRoutes = require('./mantenimientoNovedadesRoutes'); // NUEVO
const requisitosRoutes = require('./requisitosRoutes'); // NUEVO
const dependenciasRoutes = require('./dependenciasRoutes');
const afiliadoRoutes  = require('./afiliado.routes');
const borradorRoutes  = require('./borrador.routes');
const votacionesRoutes = require('./votaciones.routes');
const empresaRoutes = require('./empresa.routes');
const empresaAdminRoutes = require('./empresaAdmin.routes'); // ← Canal empresarial: administración (permiso empresa.administrar)
const convenioRoutes = require('./convenio.routes');
const tarifaRoutes = require('./tarifa.routes');
const certificadoRoutes = require('./certificado.routes');
const observacionFrecuenteRoutes = require('./observacionFrecuente.routes');
const h360Routes   = require('../h360/routes/index');   // ← Módulo Homenajes360
const r44Routes    = require('./r44Routes');              // ← Módulo R-44 Proveedores Serfunorte
const reciboCajaRoutes = require('./reciboCaja.routes');  // ← Módulo de recibos de caja y cuadre
const entregaEfectivoRoutes = require('./entregaEfectivo.routes'); // ← Recibido de efectivo (OTP)
const svRoutes     = require('../sv/routes');             // ← Módulo SerVentas CRM
const identidadRoutes = require('../identity/routes');    // ← Módulo SSO (identidad compartida)
const trkRoutes    = require('../trk/routes').router;   // ← Módulo TRIKIPELUDOS
const bigdayRoutes = require('../bigday/routes').router; // ← Módulo October Big Day
const porteriaRoutes = require('../porteria/routes').router; // ← Módulo Portería
const rutinasRoutes = require('./rutinasRoutes'); // Rutinas ejecución por QR (internas)
const publicRutinasRoutes = require('./publicRoutinasRoutes'); // Rutinas público (sin auth)
const masajesRoutes = require('../masajes/routes').router;   // ← Módulo Agenda de Masajes
const dueloRoutes = require('../duelo/routes').router;       // ← Módulo Taller de Duelo Animal (inscripción)
const velitasRoutes = require('../velitas/routes').router;   // ← Módulo Noche de Velitas (registro, pantalla y aprobación)
const hornoRoutes = require('../horno/routes').router;       // ← Módulo Horno INCOL
const carnetMasivoRoutes = require('./carnetMasivo.routes'); // ← Envío masivo de carnets (solo admin)

// Montar rutas
router.use('/auth', authRoutes);
router.use('/usuarios', usuariosRoutes);
router.use('/roles', rolesRoutes);
router.use('/sedes', sedesRoutes);
router.use('/equipos', equiposRoutes);
router.use('/mantenimientos', mantenimientosRoutes);
router.use('/rutinas', rutinasRoutes);
router.use('/public/rutina', publicRutinasRoutes);
router.use('/solicitudes', solicitudesRoutes);
router.use('/reportes', reportesRoutes);
router.use('/dashboard', dashboardRoutes);
router.use('/categorias-mantenimiento', categoriaMantenimientoRoutes);
router.use('/estados', estadoRoutes);
router.use('/plan-actividades', planActividadRoutes);
router.use('/periodicidades', periodicidadRoutes);
router.use('/programar-mantenimientos', programarMantenimientosRoutes);
router.use('/ejecucion-checklist', ejecucionChecklistRoutes);
router.use('/ejecucion-materiales', ejecucionMaterialRoutes);
router.use('/ejecucion-evidencias', ejecucionEvidenciaRoutes);
router.use('/planes-mantenimiento', planMantenimientoRoutes);
router.use('/notificaciones', notificacionesRoutes); 
router.use('/proveedores', proveedoresRoutes); 
router.use('/tipos-mantenimiento', tipoMantenimientoRoutes);
router.use('/mantenimiento-novedades', mantenimientoNovedadesRoutes); 
router.use('/requisitos', requisitosRoutes); // NUEVO
router.use('/dependencias', dependenciasRoutes); // ✅ NUEVO
// ⚠️ /afiliados/borradores debe montarse ANTES de /afiliados para evitar que
//    Express interprete "borradores" como un :id en la ruta /:id de afiliadoRoutes.
router.use('/afiliados/borradores', borradorRoutes);
router.use('/afiliados', afiliadoRoutes);
router.use('/votaciones', votacionesRoutes);
router.use('/empresas', empresaRoutes);
router.use('/empresas-admin', empresaAdminRoutes); // ← Canal empresarial: administración (permiso empresa.administrar)
router.use('/convenios', convenioRoutes); // ← Convenios empresariales parametrizables
router.use('/tarifas', tarifaRoutes);
router.use('/certificados', certificadoRoutes);
router.use('/observaciones-frecuentes', observacionFrecuenteRoutes);
router.use('/h360',   h360Routes);   // ← Módulo Homenajes360
router.use('/cym',    require('./cym.routes')); // ← Módulo CYM Mantenimiento Predios
router.use('/r44',    r44Routes);    // ← Módulo R-44 Portal Proveedores Serfunorte
router.use('/recibos', reciboCajaRoutes); // ← Recibos de caja y cuadre
router.use('/entregas-efectivo', entregaEfectivoRoutes); // ← Recibido de efectivo con OTP
router.use('/sv',     svRoutes);     // ← Módulo SerVentas CRM (Serfunorte)
router.use('/identidad', identidadRoutes); // ← SSO compartido entre apps (afiliaciones, genflow, h360...)
router.use('/trk/v1', trkRoutes);   // ← Módulo TRIKIPELUDOS (concurso de disfraces)
router.use('/bigday/v1', bigdayRoutes); // ← Módulo October Big Day (encuesta)
router.use('/porteria/v1', porteriaRoutes); // ← Módulo Portería (ingresos y salidas de vehículos)
router.use('/masajes/v1', masajesRoutes);   // ← Módulo Agenda de Masajes (bono mensual, login AD propio)
router.use('/duelo/v1', dueloRoutes);       // ← Módulo Taller de Duelo Animal (formulario público + panel)
router.use('/velitas/v1', velitasRoutes);   // ← Módulo Noche de Velitas (formulario, pantalla del evento y panel)
router.use('/horno/v1', hornoRoutes);       // ← Módulo Horno INCOL (lecturas del horno, login AD propio)
router.use('/carnets', carnetMasivoRoutes); // ← Envío masivo de carnets por WhatsApp (solo admin)

module.exports = router;