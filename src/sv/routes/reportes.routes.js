const router = require('express').Router();
const ctrl = require('../controllers/reportes.controller');
const prenec = require('../controllers/reportesPrenec.controller');
const v    = require('../validations/crm.validation');
const { validate } = require('../middleware/validate');

router.get('/dashboard',  validate(v.reportes.dashboard, 'query'), ctrl.dashboard);
router.get('/equipo',     validate(v.reportes.equipo, 'query'),    ctrl.equipo);
router.get('/equipo/gestiones', validate(v.reportes.equipoGestiones, 'query'), ctrl.equipoGestiones);
router.get('/asesor/:id', validate(v.reportes.asesor, 'query'),    ctrl.asesor);

// Reportes de Prenecesidad (spec 2026-12-09)
router.get('/prenec/nuevos',      validate(v.reportes.prenecNuevos, 'query'),      prenec.nuevos);
router.get('/prenec/descartados', validate(v.reportes.prenecDescartados, 'query'), prenec.descartados);

module.exports = router;
