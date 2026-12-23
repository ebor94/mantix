const router = require('express').Router();
const ctrl = require('../controllers/reportes.controller');
const prenec = require('../controllers/reportesPrenec.controller');
const v    = require('../validations/crm.validation');
const { validate } = require('../middleware/validate');

router.get('/dashboard',  validate(v.reportes.dashboard, 'query'), ctrl.dashboard);
router.get('/equipo',     validate(v.reportes.equipo, 'query'),    ctrl.equipo);
router.get('/equipo/gestiones', validate(v.reportes.equipoGestiones, 'query'), ctrl.equipoGestiones);
router.get('/equipo/vencidas', validate(v.reportes.equipoVencidas, 'query'), ctrl.equipoVencidas);
router.get('/asesor/:id', validate(v.reportes.asesor, 'query'),    ctrl.asesor);

// Reportes de Prenecesidad (spec 2026-12-09)
router.get('/prenec/nuevos',      validate(v.reportes.prenecNuevos, 'query'),      prenec.nuevos);
router.get('/prenec/descartados', validate(v.reportes.prenecDescartados, 'query'), prenec.descartados);

// Salas de velación (spec 2026-12-10)
router.get('/prenec/salas',        validate(v.reportes.prenecSalas, 'query'),     prenec.salas);
router.post('/prenec/salas/excel', validate(v.reportes.prenecSalasExcel, 'body'), prenec.salasExcel);

// Ventas (spec 2026-12-11)
router.get('/prenec/ventas',        validate(v.reportes.prenecVentas, 'query'),     prenec.ventas);
router.post('/prenec/ventas/excel', validate(v.reportes.prenecVentasExcel, 'body'), prenec.ventasExcel);

module.exports = router;
