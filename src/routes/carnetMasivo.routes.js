const { Router } = require('express');
const controller = require('../controllers/carnetMasivo.controller');
const validate = require('../middleware/validate');
const { auth, requireSuperAdmin } = require('../middleware/auth');
const { crearEnvioMasivoSchema } = require('../validations/carnetMasivo.validation');

const router = Router();
const guard = [auth, requireSuperAdmin];

router.post('/envio-masivo', guard, validate(crearEnvioMasivoSchema), controller.crear);
router.get('/envio-masivo', guard, controller.listar);
router.get('/envio-masivo/:id', guard, controller.detalle);
router.post('/envio-masivo/:id/reintentar-fallidos', guard, controller.reintentarFallidos);

module.exports = router;
