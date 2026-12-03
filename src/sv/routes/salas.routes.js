const router = require('express').Router();
const ctrl = require('../controllers/salas.controller');
const v    = require('../validations/salas.validation');
const { validate } = require('../middleware/validate');

router.get ('/homenajes',             ctrl.listar);
// Antes de /homenajes/:id: si no, Express la toma como el homenaje "servicios".
router.get ('/homenajes/servicios',   ctrl.servicios);
router.get ('/homenajes/:id',         ctrl.obtener);
router.get ('/homenajes/:id/gestiones', validate(v.gestiones, 'query'), ctrl.gestiones);
router.post('/homenajes/:id/atender', validate(v.atender), ctrl.atender);
router.post('/homenajes/:id/visitas', validate(v.visita),  ctrl.registrarVisita);

module.exports = router;
