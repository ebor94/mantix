const router       = require('express').Router()
const ctrl         = require('../controllers/asistencias.controller')
const reaperturaCtrl = require('../controllers/reapertura.controller')
const { requireRol } = require('../middleware/auth')

const ROLES_CAMPO  = ['asistente', 'tanatologo', 'asistente_tanatologo', 'supervisora', 'asesor', 'coordinador', 'admin']
const ROLES_AVANCE = ['asistente', 'tanatologo', 'asistente_tanatologo', 'supervisora', 'coordinador', 'contabilidad', 'admin']

// Antes de /:id, que si no captura "resumen" como identificador
router.get ('/resumen',            ctrl.resumen)
router.get ('/',                   ctrl.listar)
router.get ('/:id',                ctrl.obtener)
router.get ('/:id/historial',      ctrl.obtenerHistorial)
// Solo lectura del ERP: lo ve quien ya puede ver la asistencia.
router.get ('/:id/orden-servicio', ctrl.ordenServicioErp)
// F-01: el ingreso del ser querido registrado en portería. Aparte del detalle
// de la asistencia porque resuelve el nombre del portero por LDAP y el F-01
// tiene que abrir aunque el directorio esté caído. Sin guarda de rol, igual
// que /orden-servicio: un evento de portería no es dato reservado.
router.get ('/:id/ingreso-porteria', ctrl.ingresoPorteria)
// F-90: TODOS los movimientos de vehículo que portería registró para el caso
// —ingresos y salidas, con placa, conductor, destino y quién los registró—.
// Aparte por lo mismo que /ingreso-porteria (resuelve nombres por LDAP) y sin
// guarda de rol por lo mismo: la hora en que se movió un vehículo no es dato
// reservado.
//
// Se llamaba /salidas-porteria y devolvía solo las SALIDAS, lo que escondía los
// 23 traslados que portería registró como INGRESO. El nombre viejo no se deja
// como alias: sería una ruta que miente sobre lo que devuelve. Un cliente viejo
// en caché (es una PWA) recibirá 404 y su try/catch deja el bloque vacío hasta
// que recargue.
router.get ('/:id/eventos-porteria', ctrl.eventosPorteria)
// F-10: los R-34 que se le emitieron al proveedor por el contrato del caso.
// Lleva los valores pactados con cada proveedor, así que no se abre al
// personal del laboratorio: lo ven los mismos que ya ven los servicios
// prestados del caso.
const ROLES_VER_R34 = ['asesor', 'supervisora', 'coordinador', 'contabilidad', 'admin']
router.get ('/:id/r34',            requireRol(...ROLES_VER_R34), ctrl.r34DeLaAsistencia)
router.get ('/:id/etapa/:etapa',   ctrl.obtenerEtapa)
router.post('/',                 requireRol('asesor', 'coordinador', 'admin'), ctrl.crear)
router.post('/:id/actores',      requireRol('asesor', 'coordinador', 'admin'), ctrl.asignarActores)
router.patch('/:id/estado',      requireRol(...ROLES_AVANCE),            ctrl.cambiarEstado)
router.post('/:id/etapa',        requireRol(...ROLES_CAMPO),             ctrl.guardarEtapa)
router.post('/:id/aprobar',      requireRol('coordinador', 'contabilidad', 'admin'), ctrl.aprobar)
router.post('/:id/nota',         requireRol('contabilidad', 'coordinador', 'supervisora', 'admin'), ctrl.agregarNota)
router.post('/:id/desistir',     requireRol('asesor', 'coordinador', 'admin'), ctrl.desistir)

// Reapertura de sección con token vía Google Chat (F-01..F-07)
router.post('/:id/reapertura/solicitar', requireRol(...ROLES_CAMPO), reaperturaCtrl.solicitar)
router.post('/:id/reapertura/validar',   requireRol(...ROLES_CAMPO), reaperturaCtrl.validar)
router.patch('/:id/f01',                 requireRol(...ROLES_CAMPO), reaperturaCtrl.actualizarF01)

module.exports = router
