// Worker de envío masivo de carnets por WhatsApp.
// Envía UN carnet cada CARNET_MASIVO_INTERVAL_MS (default 30s) para no saturar
// la cuenta de WhatsApp. Persistente: al arrancar retoma los PENDIENTE.
// Corre en UNA instancia (CARNET_MASIVO_ENABLED=true) para no duplicar envíos.
const { EnvioMasivoCarnet, EnvioMasivoCarnetItem } = require('../models');
const pdfService = require('../services/pdfService');
const { sendTemplateImagenTexto } = require('../services/whatsappService');
const { buildPublicPdfUrl, obtenerCarnetBase, captionCarnet } = require('../controllers/afiliado.controller');
const logger = require('../utils/logger');

const INTERVAL = Number(process.env.CARNET_MASIVO_INTERVAL_MS || 30000);
let procesando = false;
let timer = null;

async function procesarUno() {
  const item = await EnvioMasivoCarnetItem.findOne({
    where: { estado: 'PENDIENTE' },
    include: [{ model: EnvioMasivoCarnet, as: 'envio', where: { estado: 'EN_PROCESO' }, required: true }],
    order: [['envioId', 'ASC'], ['fila', 'ASC']]
  });
  if (!item) return false;

  const datos = {
    id: `masivo_${item.id}`,
    primerNombre: item.primerNombre,
    segundoNombre: item.segundoNombre,
    primerApellido: item.primerApellido,
    segundoApellido: item.segundoApellido,
    numeroDocumento: item.numeroDocumento,
    nombreEmpresa: item.nombreEmpresa,
    vigenciaDesde: item.vigenciaDesde,
    vigenciaHasta: item.vigenciaHasta
  };

  try {
    const base = await obtenerCarnetBase();
    const carnet = await pdfService.generarCarnetImagen(datos, base);
    const urlPublica = buildPublicPdfUrl(carnet.url);
    const r = await sendTemplateImagenTexto(item.celular, urlPublica, captionCarnet(datos));
    if (r && r.success === false) throw new Error(r.error || 'WhatsApp no confirmó el envío');
    await item.update({ estado: 'ENVIADO', carnetUrl: carnet.url, error: null, enviadoAt: new Date() });
    await EnvioMasivoCarnet.increment('enviados', { where: { id: item.envioId } });
    logger.info(`[CarnetMasivo] Enviado item ${item.id} (envío ${item.envioId}) a ${item.celular}`);
  } catch (e) {
    await item.update({ estado: 'FALLIDO', error: String(e.message || e).slice(0, 2000) });
    await EnvioMasivoCarnet.increment('fallidos', { where: { id: item.envioId } });
    logger.warn(`[CarnetMasivo] Falló item ${item.id} (envío ${item.envioId}): ${e.message || e}`);
  }

  // ¿quedan pendientes en ese envío? si no, marcar COMPLETADO.
  const quedan = await EnvioMasivoCarnetItem.count({ where: { envioId: item.envioId, estado: 'PENDIENTE' } });
  if (quedan === 0) {
    await EnvioMasivoCarnet.update({ estado: 'COMPLETADO' }, { where: { id: item.envioId } });
  }
  return true;
}

async function tick() {
  if (procesando) return;
  procesando = true;
  try { await procesarUno(); }
  catch (e) { logger.error(`[CarnetMasivo] tick error: ${e.message || e}`); }
  finally { procesando = false; }
}

function start() {
  if (String(process.env.CARNET_MASIVO_ENABLED).toLowerCase() !== 'true') {
    logger.info('[CarnetMasivo] worker deshabilitado (CARNET_MASIVO_ENABLED != true)');
    return;
  }
  if (timer) return;
  timer = setInterval(tick, INTERVAL);
  logger.info(`[CarnetMasivo] worker iniciado (cada ${INTERVAL} ms)`);
  // primer tick pronto para retomar pendientes tras reinicio
  setTimeout(tick, 3000);
}

module.exports = { start, tick, procesarUno };
