const afiliadoService = require('../services/afiliado.service');
const AppError = require('../utils/AppError');
const { sendAceptacion, sendOTP, sendImagenRecibo, sendTemplateImagenTexto } = require('../services/whatsappService');
const axios = require('axios');
const { notificarNuevoVeolia, notificarCorreccionVeolia, notificarNuevoPublico, notificarNuevoAsesor } = require('../services/googleChatService');
const convenioService = require('../services/convenio.service');
const invitacionService = require('../services/invitacion.service');
const emailService = require('../services/emailService');
const { esOrigenPublico } = require('../utils/origen');
const { notificarCertificadoAfiliacion, notificarFirma, notificarValidacionFirma, notificarAprobacionPublica, notificarAnulacionAfiliacion, notificarBienvenidaEmpresarial, notificarDesistimiento } = require('../services/n8nService');
const pdfService   = require('../services/pdfService');
const excelService = require('../services/excelService');
const { sincronizarAfiliado } = require('../services/crmSync.service');
const { Afiliado, ReciboCaja, Usuario, Trazabilidad, Beneficiario, Empresa } = require('../models');
const { Op } = require('sequelize');
const otpStore  = require('../utils/otpStore');
const { encodeId, decodeId } = require('../utils/hashId');
const logger = require('../utils/logger');
const empresarialRegistro = require('../services/empresarialRegistro.service');

/**
 * Construye la URL pública del PDF de un recibo, usando la variable de
 * entorno PUBLIC_API_URL. En desarrollo (sin variable), retorna ruta relativa.
 */
function buildPublicPdfUrl(pdfUrlRelativa) {
  const base = (process.env.PUBLIC_API_URL || '').replace(/\/$/, '');
  if (!base) return pdfUrlRelativa;
  return `${base}${pdfUrlRelativa}`;
}

// ── Carné digital de afiliación ──────────────────────────────────────────────
const fs   = require('fs');
const path = require('path');

// Imagen base empaquetada localmente (evita depender de la red/TLS del host
// remoto — la descarga remota fallaba de forma intermitente con EPROTO).
const CARNET_BASE_LOCAL = path.join(__dirname, '../../assets/carnet-base.png');
const CARNET_BASE_URL =
  process.env.CARNET_BASE_URL ||
  'https://losolivoscucuta.com/difusiones/img/carnet.png';

// Cache de la imagen base con TTL de 5 min (permite actualizar el diseño sin reiniciar)
let _carnetBaseCache = { buf: null, ts: 0 };
const CARNET_BASE_TTL_MS = 5 * 60 * 1000;

async function obtenerCarnetBase() {
  // 1) Preferir el archivo local (robusto, sin red).
  try {
    if (fs.existsSync(CARNET_BASE_LOCAL)) {
      return fs.readFileSync(CARNET_BASE_LOCAL);
    }
  } catch (_) { /* si falla la lectura local, se intenta el remoto */ }

  // 2) Fallback: descargar de CARNET_BASE_URL (cacheada).
  if (_carnetBaseCache.buf && (Date.now() - _carnetBaseCache.ts) < CARNET_BASE_TTL_MS) {
    return _carnetBaseCache.buf;
  }
  const res = await axios.get(CARNET_BASE_URL, { responseType: 'arraybuffer', timeout: 10000 });
  const buf = Buffer.from(res.data);
  _carnetBaseCache = { buf, ts: Date.now() };
  return buf;
}

// ── Base del carné de MASCOTA (diseño "Plan Exequial para Mascotas") ──
const CARNET_MASCOTA_BASE_LOCAL = path.join(__dirname, '../../assets/carnet-mascota-base.png');
const CARNET_MASCOTA_BASE_URL = process.env.CARNET_MASCOTA_BASE_URL || null;
let _carnetMascotaBaseCache = { buf: null, ts: 0 };

async function obtenerCarnetMascotaBase() {
  try {
    if (fs.existsSync(CARNET_MASCOTA_BASE_LOCAL)) {
      return fs.readFileSync(CARNET_MASCOTA_BASE_LOCAL);
    }
  } catch (_) { /* intenta remoto si está configurado */ }
  if (!CARNET_MASCOTA_BASE_URL) {
    throw new Error('No hay base del carné de mascota (assets/carnet-mascota-base.png o CARNET_MASCOTA_BASE_URL)');
  }
  if (_carnetMascotaBaseCache.buf && (Date.now() - _carnetMascotaBaseCache.ts) < CARNET_BASE_TTL_MS) {
    return _carnetMascotaBaseCache.buf;
  }
  const res = await axios.get(CARNET_MASCOTA_BASE_URL, { responseType: 'arraybuffer', timeout: 10000 });
  const buf = Buffer.from(res.data);
  _carnetMascotaBaseCache = { buf, ts: Date.now() };
  return buf;
}

function captionCarnetMascota(afiliado, mascota) {
  const duenio = [afiliado.primerNombre, afiliado.primerApellido].filter(Boolean).join(' ');
  const nombre = (mascota.primerApellido || 'tu mascota');
  return `Carné de afiliación de ${nombre}${duenio ? ' (propietario: ' + duenio + ')' : ''} — Plan Exequial para Mascotas, Red Los Olivos.`;
}

/**
 * Tras aprobar: si el afiliado tiene mascotas, genera y envía por WhatsApp
 * un carné por cada mascota registrada (solo si el afiliado tiene WhatsApp).
 * Fire-and-forget: cualquier fallo se registra pero no interrumpe la aprobación.
 */
async function emitirCarnetsMascotas(afiliado) {
  try {
    if (Number(afiliado.celularTieneWhatsapp) !== 1 || !afiliado.celular) return;
    const mascotas = await Beneficiario.findAll({
      where: { afiliadoId: afiliado.id, tipoBeneficiario: 'MASCOTA' }
    });
    if (!mascotas.length) return;

    const base = await obtenerCarnetMascotaBase();
    const afiliadoPlain = afiliado.toJSON ? afiliado.toJSON() : afiliado;
    for (let idx = 0; idx < mascotas.length; idx++) {
      const m = mascotas[idx];
      try {
        // Espaciar los envíos: WhatsApp descarta/limita mensajes en ráfaga a un
        // mismo número (por eso antes solo llegaba un carné de dos). ~6s entre
        // cada envío. También da margen tras el carné del afiliado (enviado antes).
        // Es fire-and-forget: el delay no afecta la respuesta de la aprobación.
        await new Promise(r => setTimeout(r, 6000));
        const carnet = await pdfService.generarCarnetMascotaImagen(m.toJSON(), afiliadoPlain, base);
        const url = buildPublicPdfUrl(carnet.url);
        await sendTemplateImagenTexto(afiliado.celular, url, captionCarnetMascota(afiliado, m));
      } catch (e) {
        logger.warn(`[CarnetMascota] No se pudo generar/enviar el carné de la mascota ${m.id} (afiliado ${afiliado.id}): ${e.message || e}`);
      }
    }
  } catch (e) {
    logger.warn(`[CarnetMascota] Error emitiendo carnés de mascota del afiliado ${afiliado.id}: ${e.message || e}`);
  }
}

function captionCarnet(afiliado) {
  // Una sola línea: los parámetros de plantilla de WhatsApp NO admiten saltos
  // de línea (ni tabs ni >4 espacios); si los lleva, WhatsApp rechaza el envío
  // aunque 1msg devuelva 200 (el mensaje nunca llega).
  return (
    'Te compartimos tu carné digital de afiliación a Los Olivos. ' +
    'Guárdalo en tu celular para tenerlo siempre a la mano y compártelo con tu grupo familiar protegido. ' +
    'Gracias por confiar en nosotros para proteger lo más valioso: tu familia.'
  );
}

/**
 * Fire-and-forget tras la aprobación: genera el carné digital, lo envía por
 * WhatsApp al afiliado (solo si celularTieneWhatsapp === 1) y dispara el
 * webhook n8n del certificado incluyendo la URL del carné para que n8n lo
 * envíe por correo y lo archive en la carpeta Drive del afiliado.
 */
async function emitirCarnetYCertificado(afiliadoId, aprobadoPor) {
  let carnetUrl = null;
  try {
    const afiliado = await Afiliado.findByPk(afiliadoId);
    if (afiliado) {
      const base   = await obtenerCarnetBase();
      const carnet = await pdfService.generarCarnetImagen(afiliado.toJSON(), base);
      carnetUrl    = buildPublicPdfUrl(carnet.url);

      if (Number(afiliado.celularTieneWhatsapp) === 1 && afiliado.celular) {
        await sendTemplateImagenTexto(afiliado.celular, carnetUrl, captionCarnet(afiliado));
      }

      // Si el afiliado tiene mascotas, enviar un carné por cada una al WhatsApp.
      await emitirCarnetsMascotas(afiliado);
    }
  } catch (e) {
    logger.warn(`[Carnet] No se pudo generar/enviar el carné del afiliado ${afiliadoId}: ${e.message || e}`);
  }
  // Siempre disparar el certificado (con carnetUrl si se generó → correo + Drive en n8n)
  await notificarCertificadoAfiliacion(afiliadoId, aprobadoPor, carnetUrl);
}

// Imagen genérica de Los Olivos para el WhatsApp de anulación (la plantilla
// texto_imagen_generico exige un header de imagen).
const BANNER_ANULACION_URL = 'https://losolivoscucuta.com/difusiones/img/cabecera%20olivos.png';

/**
 * Fire-and-forget tras anular: avisa al cliente por WhatsApp (si tiene) y por
 * correo (vía n8n) que su afiliación fue anulada, con el motivo.
 */
async function emitirNotificacionAnulacion(afiliado, motivo, anuladoPor) {
  try {
    if (Number(afiliado.celularTieneWhatsapp) === 1 && afiliado.celular) {
      const nombre = [afiliado.primerNombre, afiliado.primerApellido].filter(Boolean).join(' ');
      const texto = `Hola${nombre ? ' ' + nombre : ''}, te informamos que tu afiliación a Los Olivos ha sido ANULADA.` +
        `${motivo ? ' Motivo: ' + motivo + '.' : ''} Para más información comunícate con nosotros.`;
      await sendTemplateImagenTexto(afiliado.celular, BANNER_ANULACION_URL, texto);
    }
  } catch (e) {
    logger.warn(`[Anulacion] WhatsApp falló para afiliado ${afiliado.id}: ${e.message || e}`);
  }
  // Correo vía n8n (siempre; n8n decide si hay email).
  await notificarAnulacionAfiliacion(afiliado.id, motivo, anuladoPor);
}

/**
 * Fire-and-forget: genera el PDF del recibo recién emitido y lo envía
 * por WhatsApp al cliente. No bloquea la respuesta HTTP de la afiliación.
 */
async function emitirPdfYEnviarWhatsapp(afiliadoId) {
  try {
    const recibo = await ReciboCaja.findOne({
      where: { afiliadoId },
      include: [{ model: Usuario, as: 'asesor' }]
    });
    if (!recibo) return; // POSFECHADO u otra forma sin recibo

    const afiliado = await Afiliado.findByPk(afiliadoId);
    if (!afiliado) return;

    const reciboJson   = recibo.toJSON();
    const afiliadoJson = afiliado.toJSON();
    const asesorJson   = recibo.asesor ? recibo.asesor.toJSON() : null;

    // 1) Generar PDF — solo para que quede disponible en /mis-recibos
    const pdfInfo = await pdfService.generarReciboCajaPDF(reciboJson, afiliadoJson, asesorJson);
    await recibo.update({ pdfUrl: pdfInfo.url });

    // 2) Generar la imagen-voucher PNG. Se descarga en el servidor en
    //    uploads/recibos/{numeroRecibo}.png y queda accesible via PUBLIC_API_URL.
    const imgInfo = await pdfService.generarReciboCajaImagen(
      reciboJson, afiliadoJson, asesorJson
    );

    // 3) Enviar la imagen al cliente por WhatsApp usando la plantilla
    //    texto_imagen_generico (header=image.link, body=texto). El payload
    //    se construye exactamente como exige 1msg.
    const urlImagenPublica = buildPublicPdfUrl(imgInfo.url);
    const result = await sendImagenRecibo(
      afiliado.celular,
      urlImagenPublica,
      recibo.numeroRecibo,
      recibo.valor
    );

    if (result.success) {
      await recibo.update({
        whatsappEnviado: true,
        whatsappEnviadoAt: new Date()
      });
    }
  } catch (err) {
    logger.error('[ReciboCaja] Error en emitirPdfYEnviarWhatsapp:', err.message || err);
  }
}

// ── Helpers ──────────────────────────────────────────────────────────────────

// true si la empresa de la afiliación está marcada para emitir certificado + firma
// (excepción por empresa a la exclusión del canal empresarial). empresaId null → false.
async function empresaEmiteCertificadoFirma(empresaId) {
  if (!empresaId) return false;
  const emp = await Empresa.findByPk(empresaId, { attributes: ['emiteCertificadoFirma'] });
  return emp?.emiteCertificadoFirma === 1;
}

function extractFiles(req, body) {
  if (req.files?.soporte?.[0])             body.soportePago          = req.files.soporte[0].filename;
  if (req.files?.cedulaFrontal?.[0])       body.cedulaFrontal        = req.files.cedulaFrontal[0].filename;
  if (req.files?.cedulaReverso?.[0])       body.cedulaReverso        = req.files.cedulaReverso[0].filename;

  // Contratos de la competencia: varios archivos. El body puede traer los ya
  // guardados que el usuario conservó (contratosCompetencia = [url, ...]); se
  // fusionan con los archivos nuevos subidos en esta petición (máx 10).
  const contratosExistentes = Array.isArray(body.contratosCompetencia)
    ? body.contratosCompetencia.filter(Boolean)
    : (body.contratosCompetencia ? [body.contratosCompetencia] : []);
  const contratosNuevos = (req.files?.contratoCompetencia || []).map(f => f.filename);
  const contratosCompetencia = [...contratosExistentes, ...contratosNuevos].slice(0, 10);
  body.contratosCompetencia = contratosCompetencia.length ? contratosCompetencia : null;

  if (Array.isArray(body.beneficiarios)) {
    body.beneficiarios = body.beneficiarios.map((b, i) => {
      const file        = req.files?.[`beneficiario_doc_${i}`]?.[0];
      const fileReverso = req.files?.[`beneficiario_doc_reverso_${i}`]?.[0];
      const out = { ...b };
      if (file)        out.documentoUrl        = file.filename;
      if (fileReverso) out.documentoReversoUrl = fileReverso.filename;
      return out;
    });
  }
}

/**
 * Enmascara un teléfono mostrando solo los últimos 3 dígitos.
 * "3143678786" → "3XX XXX X786"
 */
function maskPhone(phone) {
  const p = String(phone).replace(/\D/g, '');
  if (p.length < 4) return '****';
  const visible = p.slice(-3);
  const hidden = p.slice(0, -3).replace(/\d/g, 'X');
  // Formato: primero dígito + XX XXX X + últimos 3
  if (p.length === 10) {
    return `${p[0]}XX XXX X${visible}`;
  }
  return `${hidden}${visible}`;
}

/** Genera un OTP numérico de 5 dígitos */
function generarOtp() {
  return String(Math.floor(10000 + Math.random() * 90000));
}

// ── Registros ─────────────────────────────────────────────────────────────────

async function create(req, res, next) {
  try {
    const body = { ...req.body };
    extractFiles(req, body);
    body.asesorId = req.usuario.id;
    body.origen = 'ASESOR';
    const result = await afiliadoService.createAfiliadoWithBeneficiarios(body);
    // Canal empresarial: NO se envía el WhatsApp de aceptación de tratamiento de
    // datos (la empresa gestiona el consentimiento). Resto de canales sí.
    if (body.canal !== 'EMPRESARIAL') {
      Afiliado.count({ where: { celular: body.celular } })
        .then(count => { if (count <= 1) sendAceptacion(body.celular).catch(() => {}); })
        .catch(() => {});
    }
    // Fire-and-forget: generar PDF del recibo (si se emitió) y enviarlo por WhatsApp
    emitirPdfYEnviarWhatsapp(result.id).catch(() => {});

    // Fire-and-forget: solicitar envío de la firma electrónica via n8n
    // (solo canal ASESOR estándar; createPublico/Veolia NO debe disparar esto.
    // Tampoco aplica a EMPRESARIAL: ese canal no usa el flujo de firma).
    // Canal asesor estándar SIEMPRE dispara firma. El canal empresarial solo
    // si la empresa está marcada (flag por empresa) — así COOHEM firma como el
    // asesor sin afectar a Veolia (que entra por createPublico, no por aquí).
    // Se usa result.empresaId: la empresa se resuelve por NIT en el servicio.
    if (body.canal !== 'EMPRESARIAL' || await empresaEmiteCertificadoFirma(result.empresaId)) {
      notificarFirma(result.id).catch(() => {});
    }

    // Fire-and-forget: sincronizar con sv_crm_personas + prospecto (estado AFILIADO,
    // asignado al equivalente del asesor en el CRM vía el puente de identidad SSO).
    sincronizarAfiliado(result, req.usuario).catch(() => {});

    // Fire-and-forget: notificar la nueva afiliación al chat de Google.
    const asesorNombre = [req.usuario?.nombre, req.usuario?.apellido].filter(Boolean).join(' ').trim()
      || `user:${req.usuario?.id || 'desconocido'}`;
    notificarNuevoAsesor(result, asesorNombre);

    res.status(201).json({ success: true, message: 'Afiliado registrado exitosamente', data: result });
  } catch (error) {
    next(error);
  }
}

async function createPublico(req, res, next) {
  try {
    const body = { ...req.body };
    extractFiles(req, body);
    body.asesorId = null;
    body.origen = 'VEOLIA';
    body.notificacionRecibo = 0;
    const result = await afiliadoService.createAfiliadoWithBeneficiarios(body);
    Afiliado.count({ where: { celular: body.celular } })
      .then(count => { if (count <= 1) sendAceptacion(body.celular).catch(() => {}); })
      .catch(() => {});
    // Notificación Google Chat — fire-and-forget
    notificarNuevoVeolia({ ...body, beneficiarios: body.beneficiarios || [] });

    res.status(201).json({ success: true, message: 'Afiliado registrado exitosamente', data: result });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /afiliados/convenio/:slug
 *
 * Registro público de un convenio empresarial. Mismo canal que Veolia (sin
 * sesión), pero con dos diferencias que importan:
 *
 *  1. Los datos de la empresa y los defaults comerciales se FUERZAN desde la
 *     fila del convenio, pisando lo que venga del cliente. En /veolia el NIT
 *     viaja en el cuerpo y afiliado.service lo usa para crear la empresa si no
 *     existe, lo que permite a un anónimo insertar empresas arbitrarias. Aquí
 *     eso no puede pasar: el cliente no elige ni el NIT ni el plan.
 *
 *  2. El grupo familiar se valida contra las reglas del convenio dentro de
 *     afiliado.service (ver assertReglasConvenio), así que un POST con curl
 *     saltándose el formulario recibe 400 con el detalle de lo que incumple.
 */
async function createPublicoConvenio(req, res, next) {
  try {
    const convenio = await convenioService.obtenerPorSlug(req.params.slug);
    if (!convenio) throw new AppError('Convenio no encontrado o no disponible', 404);

    const body = { ...req.body };
    extractFiles(req, body);

    body.asesorId = null;
    body.origen = 'CONVENIO';
    body.notificacionRecibo = 0;

    // Datos que define el convenio, no el cliente.
    body.convenioId    = convenio.id;
    body.nit           = convenio.nit || null;
    body.nombreEmpresa = convenio.nombre;
    body.canal         = convenio.canal;
    body.producto      = convenio.producto;
    body.grupo         = convenio.grupo;

    // Campos propios de Veolia: no aplican a un convenio.
    body.unidadNegocio = null;
    body.planVeolia    = null;

    const result = await afiliadoService.createAfiliadoWithBeneficiarios(body);

    Afiliado.count({ where: { celular: body.celular } })
      .then(count => { if (count <= 1) sendAceptacion(body.celular).catch(() => {}); })
      .catch(() => {});

    // Notificaciones fire-and-forget: si fallan no rompen la respuesta.
    const contacto = convenio.json('contacto') || {};
    const formulario = convenio.json('formulario') || {};
    if (contacto.googleChat?.notificar !== false) {
      notificarNuevoPublico(
        { ...body, beneficiarios: body.beneficiarios || [] },
        {
          etiqueta: contacto.googleChat?.etiqueta || convenio.nombre,
          mostrarAsistencia: formulario.mostrarAsistenciaFueraDeCasa !== false
        }
      );
    }
    if (contacto.notificarA) {
      notificarRegistroConvenio(contacto.notificarA, convenio, result).catch(() => {});
    }

    res.status(201).json({ success: true, message: 'Afiliado registrado exitosamente', data: result });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /afiliados/publico/empresa/:slug
 *
 * Configuración pública del canal empresarial para el formulario de
 * autoafiliación: nombre, NIT, vigencia y planes disponibles (con sus
 * reglas). No expone asesorId ni ningún otro dato interno de la empresa.
 */
async function getPublicoEmpresa(req, res, next) {
  try {
    const e = await empresarialRegistro.buscarEmpresaPublicaPorSlug(req.params.slug);
    res.json({
      success: true,
      data: {
        nombre: e.nombre,
        nit: e.nit,
        vigenciaInicio: e.vigenciaInicio,
        vigenciaCierre: e.vigenciaCierre,
        permiteMascotas: e.permiteMascotas,
        planes: (e.planes || []).map(p => ({ planTipo: p.planTipo, valorMensual: p.valorMensual, reglas: p.reglas }))
      }
    });
  } catch (err) { next(err); }
}

/**
 * POST /afiliados/publico/empresa/:slug/cotizar
 *
 * Dry-run de cotización para el formulario público: el NIT se fuerza desde
 * la empresa resuelta por slug, no desde el cuerpo, para que un anónimo no
 * pueda cotizar (ni, de rebote, sondear) el plan de una empresa distinta.
 */
async function cotizarPublicoEmpresa(req, res, next) {
  try {
    const e = await empresarialRegistro.buscarEmpresaPublicaPorSlug(req.params.slug);
    const data = await empresarialRegistro.cotizar({ ...req.body, nit: e.nit });
    res.json({ success: true, data });
  } catch (err) { next(err); }
}

/**
 * POST /afiliados/publico/empresa/:slug/registrar
 *
 * Registro público del canal empresarial. Mismo espíritu que
 * createPublicoConvenio: el cliente no elige canal, NIT, empresa, producto
 * ni origen — todo eso se fuerza desde la empresa resuelta por slug. El
 * `grupo` (=planTipo) sí viene del cliente, pero queda validado contra los
 * planes de la empresa dentro de afiliadoService.createAfiliadoWithBeneficiarios
 * (rama EMPRESARIAL), que también exige la empresa configurada y recalcula
 * el contrato en servidor.
 */
async function createPublicoEmpresa(req, res, next) {
  try {
    const e = await empresarialRegistro.buscarEmpresaPublicaPorSlug(req.params.slug);

    const body = { ...req.body };
    body.canal = 'EMPRESARIAL';
    body.nit = e.nit;
    body.empresaId = e.id;
    body.producto = 'INTEGRAL';
    body.origen = 'CONVENIO_PUBLICO';
    body.asesorId = e.asesorId || null;
    delete body.estadoRegistro;

    const result = await afiliadoService.createAfiliadoWithBeneficiarios(body);
    res.status(201).json({ success: true, data: result });
  } catch (err) { next(err); }
}

/**
 * Aviso a talento humano de la empresa por cada registro nuevo del convenio.
 * El destinatario se configura en `convenios.contacto.notificarA`.
 */
async function notificarRegistroConvenio(destinatario, convenio, afiliado) {
  const nombre = [afiliado.primerNombre, afiliado.segundoNombre, afiliado.primerApellido, afiliado.segundoApellido]
    .filter(Boolean).join(' ');
  const beneficiarios = afiliado.beneficiarios?.length ?? 0;

  return emailService.enviarNotificacion(
    destinatario,
    `Nueva afiliación registrada — ${convenio.nombre}`,
    `Se registró una nueva afiliación por el convenio <strong>${convenio.nombre}</strong>.
     <ul>
       <li><strong>Colaborador:</strong> ${nombre}</li>
       <li><strong>Documento:</strong> ${afiliado.tipoDocumento} ${afiliado.numeroDocumento}</li>
       <li><strong>Grupo familiar:</strong> ${beneficiarios} beneficiario(s)</li>
     </ul>
     La afiliación quedó pendiente de aprobación por parte de Los Olivos.`
  );
}

/**
 * POST /afiliados/convenio/invitacion/:token
 *
 * Registro público de autoafiliación por invitación de nómina (Task 4).
 * Mismo canal público que createPublicoConvenio (sin sesión), con dos
 * diferencias respecto a ese:
 *
 *  1. El convenio NO se identifica por slug en la URL sino por el token de
 *     invitación: invitacionService.resolverToken hace las cinco
 *     comprobaciones (token existe, no usado, no vencido, convenio activo,
 *     empleado activo en la nómina) antes de dejar seguir.
 *
 *  2. La identidad del titular (documento y nombres) se fuerza desde el
 *     empleado de nómina, igual que el convenio fuerza nit/canal/producto/
 *     grupo en createPublicoConvenio: el cliente no puede autoafiliar a otra
 *     persona con un link ajeno cambiando el documento en el payload.
 *
 * La invitación se marca usada DENTRO de la misma transacción que crea el
 * afiliado (afiliadoService.createAfiliadoConInvitacion), así que un doble
 * submit concurrente con el mismo token no puede generar dos afiliados — ver
 * el docstring de esa función y de invitacionService.marcarUsada.
 */
async function createPublicoConvenioInvitacion(req, res, next) {
  try {
    const token = req.params.token;
    const { convenio: convenioPublico, empleado } = await invitacionService.resolverToken(token);

    // resolverToken devuelve la proyección pública del convenio (toPublicJSON),
    // que deliberadamente no incluye el id ni datos internos de contacto. Se
    // vuelve a cargar por slug — mismo helper que usa createPublicoConvenio —
    // para tener el registro completo (id, nit, contacto, etc.) sin tocar
    // invitacion.service.js.
    const convenio = await convenioService.obtenerPorSlug(convenioPublico.slug);
    if (!convenio) throw new AppError('Convenio no encontrado o no disponible', 404);

    const body = { ...req.body };
    extractFiles(req, body);

    body.asesorId = null;
    body.origen = 'CONVENIO';
    body.notificacionRecibo = 0;

    // Datos que define el convenio, no el cliente (igual que createPublicoConvenio).
    body.convenioId    = convenio.id;
    body.nit           = convenio.nit || null;
    body.nombreEmpresa = convenio.nombre;
    body.canal         = convenio.canal;
    body.producto      = convenio.producto;
    body.grupo         = convenio.grupo;

    // Identidad del titular: se fuerza desde el empleado de nómina, nunca
    // desde el body — el cliente no puede autoafiliar a otra persona con un
    // link de invitación ajeno.
    body.tipoDocumento   = empleado.tipoDocumento;
    body.numeroDocumento = empleado.numeroDocumento;
    body.primerNombre    = empleado.primerNombre;
    body.primerApellido  = empleado.primerApellido;

    // Campos propios de Veolia: no aplican a un convenio.
    body.unidadNegocio = null;
    body.planVeolia    = null;

    const result = await afiliadoService.createAfiliadoConInvitacion(body, token);

    Afiliado.count({ where: { celular: body.celular } })
      .then(count => { if (count <= 1) sendAceptacion(body.celular).catch(() => {}); })
      .catch(() => {});

    // Notificaciones fire-and-forget: si fallan no rompen la respuesta.
    const contacto = convenio.json('contacto') || {};
    const formulario = convenio.json('formulario') || {};
    if (contacto.googleChat?.notificar !== false) {
      notificarNuevoPublico(
        { ...body, beneficiarios: body.beneficiarios || [] },
        {
          etiqueta: contacto.googleChat?.etiqueta || convenio.nombre,
          mostrarAsistencia: formulario.mostrarAsistenciaFueraDeCasa !== false
        }
      );
    }
    if (contacto.notificarA) {
      notificarRegistroConvenio(contacto.notificarA, convenio, result).catch(() => {});
    }

    res.status(201).json({ success: true, message: 'Afiliado registrado exitosamente', data: result });
  } catch (error) {
    next(error);
  }
}

// ── Consultas ─────────────────────────────────────────────────────────────────

async function getAll(req, res, next) {
  try {
    const afiliados = await afiliadoService.getAllAfiliados(req.usuario);
    res.json({ success: true, data: afiliados });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /afiliados/por-hash/:hash
 * Carga pública de una afiliación rechazada/parcial usando el hash cifrado.
 * No requiere autenticación — el hash es el control de acceso.
 */
async function getByHash(req, res, next) {
  try {
    const id = decodeId(req.params.hash);
    if (!id) throw new AppError('Enlace inválido o expirado', 400);
    const afiliado = await afiliadoService.getAfiliadoById(id);
    if (!afiliado) throw new AppError('Afiliado no encontrado', 404);
    if (!afiliado.rechazado && !afiliado.rechazadoParcial && !afiliado.anulado) {
      throw new AppError('Esta afiliación no está pendiente de corrección', 400);
    }
    res.json({ success: true, data: afiliado });
  } catch (error) {
    next(error);
  }
}

async function getById(req, res, next) {
  try {
    // Se pasa req.usuario para aplicar whereConFiltroAsesor + whereConFiltroEmpresa
    // (Task 4): un usuario con empresa_id no puede ver afiliados de otra
    // empresa. El chequeo manual de abajo (ownership por asesorId) se
    // conserva sin tocar para el canal ASESOR existente.
    const afiliado = await afiliadoService.getAfiliadoById(req.params.id, req.usuario);
    if (!afiliado) throw new AppError('Afiliado no encontrado', 404);
    const usuario = req.usuario;
    if (!usuario.es_super_admin) {
      const permisos = typeof usuario.rol?.permisos === 'string'
        ? JSON.parse(usuario.rol.permisos)
        : (usuario.rol?.permisos || {});
      const pAfil = permisos.afiliaciones || {};
      const pEmpresa = permisos.empresa || {};
      // El chequeo de ownership por asesorId es la dimensión ASESOR
      // (ver_todas la exime); un usuario EMPRESA_RRHH nunca es dueño por
      // asesorId (no es asesor), así que se lo exime de ESTA verificación
      // vía `empresa.ver_afiliaciones` — su alcance real ya quedó acotado a
      // su propia empresa por whereConFiltroEmpresa en la consulta de arriba
      // (Fix 4.4: si el afiliado fuera de otra empresa, la consulta ya
      // habría devuelto null y ni siquiera llegaríamos aquí).
      if (!pAfil.ver_todas && !pEmpresa.ver_afiliaciones && afiliado.asesorId !== usuario.id) {
        throw new AppError('No tienes permiso para ver esta afiliación', 403);
      }
    }
    res.json({ success: true, data: afiliado });
  } catch (error) {
    next(error);
  }
}

async function getPendientes(req, res, next) {
  try {
    const afiliados = await afiliadoService.getPendientes(req.usuario, { asesorId: req.query.asesorId });
    res.json({ success: true, data: afiliados });
  } catch (error) {
    next(error);
  }
}

async function getAprobados(req, res, next) {
  try {
    const { desde, hasta, asesorId } = req.query;
    const afiliados = await afiliadoService.getAprobados(req.usuario, { desde, hasta, asesorId });
    res.json({ success: true, data: afiliados });
  } catch (error) {
    next(error);
  }
}

/**
 * Reenviar el correo de solicitud de firma (clausulado) al afiliado.
 * Dispara el mismo webhook n8n que el registro (notificarFirma), pero a demanda
 * desde /mis-afiliaciones. Solo el asesor dueño de la afiliación o un
 * super_admin pueden reenviarla, y solo aplica al canal ASESOR (Veolia/convenio
 * no usan este flujo de firma).
 */
async function reenviarFirma(req, res, next) {
  try {
    const { id } = req.params;
    const afiliado = await Afiliado.findByPk(id);
    if (!afiliado) throw new AppError('Afiliado no encontrado', 404);

    const esDueno = Number(afiliado.asesorId) === Number(req.usuario.id);
    if (!esDueno && !req.usuario.es_super_admin) {
      throw new AppError('No tienes permiso para reenviar la firma de esta afiliación', 403);
    }
    if (afiliado.origen !== 'ASESOR') {
      throw new AppError('El reenvío de firma solo aplica a afiliaciones del canal asesor', 400);
    }
    if (afiliado.canal === 'EMPRESARIAL' && !(await empresaEmiteCertificadoFirma(afiliado.empresaId))) {
      throw new AppError('El reenvío de firma no aplica al canal empresarial', 400);
    }

    // Se espera (await) para reportar el resultado real al usuario, a diferencia
    // del registro que la dispara fire-and-forget.
    const result = await notificarFirma(afiliado.id);
    if (!result) {
      throw new AppError('No se pudo enviar el correo de firma. Intenta de nuevo en unos minutos.', 502);
    }
    res.json({ success: true, message: 'Correo de firma enviado al afiliado' });
  } catch (error) {
    next(error);
  }
}

/**
 * Valida la firma electrónica (Adobe) de una afiliación a demanda: dispara el
 * workflow n8n de validación (búsqueda Gmail por el correo del afiliado). Solo
 * el asesor dueño o super_admin, solo canal ASESOR, y solo si aún no está
 * firmada. Async: el workflow marca `fechaFirmaAdobe` al terminar.
 */
async function validarFirma(req, res, next) {
  try {
    const { id } = req.params;
    const afiliado = await Afiliado.findByPk(id);
    if (!afiliado) throw new AppError('Afiliado no encontrado', 404);

    const esDueno = Number(afiliado.asesorId) === Number(req.usuario.id);
    if (!esDueno && !req.usuario.es_super_admin) {
      throw new AppError('No tienes permiso para validar la firma de esta afiliación', 403);
    }
    if (afiliado.origen !== 'ASESOR') {
      throw new AppError('La validación de firma solo aplica a afiliaciones del canal asesor', 400);
    }
    if (afiliado.canal === 'EMPRESARIAL' && !(await empresaEmiteCertificadoFirma(afiliado.empresaId))) {
      throw new AppError('La validación de firma no aplica al canal empresarial', 400);
    }
    if (afiliado.fechaFirmaAdobe) {
      throw new AppError('La afiliación ya tiene la firma validada', 400);
    }
    if (!afiliado.email) {
      throw new AppError('El afiliado no tiene correo registrado', 400);
    }

    const result = await notificarValidacionFirma(afiliado.id, afiliado.email);
    if (!result) {
      throw new AppError('No se pudo iniciar la validación de firma. Intenta de nuevo en unos minutos.', 502);
    }
    res.json({ success: true, message: 'Validación de firma iniciada' });
  } catch (error) {
    next(error);
  }
}

/**
 * Reenvía por WhatsApp los carnés de mascota de una afiliación aprobada (a
 * demanda). Útil cuando WhatsApp descartó alguno en ráfaga tras la aprobación.
 * Solo el asesor dueño o super_admin, afiliación aprobada, con WhatsApp y al
 * menos una mascota. Fire-and-forget: responde de inmediato y los carnés salen
 * en segundo plano con el mismo espaciado anti-ráfaga.
 */
async function reenviarCarnetsMascotas(req, res, next) {
  try {
    const { id } = req.params;
    const afiliado = await Afiliado.findByPk(id);
    if (!afiliado) throw new AppError('Afiliado no encontrado', 404);

    const esDueno = Number(afiliado.asesorId) === Number(req.usuario.id);
    if (!esDueno && !req.usuario.es_super_admin) {
      throw new AppError('No tienes permiso para reenviar los carnés de esta afiliación', 403);
    }
    if (Number(afiliado.estadoRegistro) !== 1) {
      throw new AppError('Solo se pueden reenviar carnés de afiliaciones aprobadas', 400);
    }
    if (Number(afiliado.celularTieneWhatsapp) !== 1 || !afiliado.celular) {
      throw new AppError('El afiliado no tiene WhatsApp registrado; no se pueden enviar los carnés', 400);
    }
    const nMascotas = await Beneficiario.count({
      where: { afiliadoId: afiliado.id, tipoBeneficiario: 'MASCOTA' }
    });
    if (nMascotas === 0) throw new AppError('Esta afiliación no tiene mascotas', 400);

    emitirCarnetsMascotas(afiliado).catch(() => {});
    res.json({ success: true, message: `Reenvío iniciado: ${nMascotas} carné(s) de mascota a WhatsApp ${afiliado.celular}` });
  } catch (error) {
    next(error);
  }
}

async function getRechazados(req, res, next) {
  try {
    const afiliados = await afiliadoService.getRechazados(req.usuario);
    // Usar hashCorreccion guardado en BD; si no existe (ej. rechazo total), calcular al vuelo
    const data = afiliados.map(a => ({
      ...a.toJSON(),
      hash: a.hashCorreccion || encodeId(a.id)
    }));
    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
}

// GET /afiliados/anulados — afiliaciones anuladas (para el tab "Anulados" del
// asesor y la retoma). Incluye el hash para que el asesor pueda retomarla vía
// /corregir/:hash, igual que las rechazadas.
async function getAnulados(req, res, next) {
  try {
    const afiliados = await afiliadoService.getAnulados(req.usuario);
    const data = afiliados.map(a => ({
      ...a.toJSON(),
      hash: a.hashCorreccion || encodeId(a.id)
    }));
    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
}

// ── Aprobación / rechazo ──────────────────────────────────────────────────────

async function aprobar(req, res, next) {
  try {
    const numeroContrato = req.body?.numeroContrato;
    if (!numeroContrato || String(numeroContrato).trim() === '') {
      throw new AppError('El número de contrato es obligatorio para aprobar', 400);
    }
    const afiliado = await afiliadoService.aprobarAfiliado(req.params.id, req.usuario.id, numeroContrato);

    // Fire-and-forget: disparar webhook de n8n para generar/enviar el
    // certificado de afiliación. No bloquea la respuesta al frontend
    // y si falla solo queda en logs (la aprobación ya persistió).
    const aprobadoPor = [req.usuario?.nombre, req.usuario?.apellido]
      .filter(Boolean).join(' ').trim() || `user:${req.usuario?.id || 'desconocido'}`;

    // Retoma de una afiliación anulada: el carné, el certificado y el recibo ya
    // se emitieron en la aprobación original. Al re-aprobar NO se genera nada
    // nuevo (conserva recibo y vigencias); solo cambia a aprobada.
    if (Number(afiliado.esRetoma) === 1) {
      logger.info(`[Afiliado.aprobar] Retoma ${afiliado.id} re-aprobada sin re-emitir carné/certificado/recibo.`);
    // OJO: Veolia usa canal='EMPRESARIAL' de forma histórica pero NO es el canal
    // empresarial real (ese es origen ASESOR/CONVENIO_PUBLICO). Veolia debe
    // seguir el flujo normal (certificado + aprobación pública), no la bienvenida.
    } else if (afiliado.canal === 'EMPRESARIAL' && afiliado.origen !== 'VEOLIA'
        && !(await empresaEmiteCertificadoFirma(afiliado.empresaId))) {
      // Canal empresarial: NO lleva certificado ni carné por WhatsApp. En su
      // lugar se dispara el workflow de bienvenida (correo al afiliado + copia
      // al correo matriculado en la empresa). Fire-and-forget.
      notificarBienvenidaEmpresarial(afiliado.id).catch((err) => {
        logger.warn(`[Afiliado.aprobar] Bienvenida empresarial falló: ${err?.message || err}`);
      });
    } else {
      // Resto de canales: genera el carné (WhatsApp al afiliado) y dispara el
      // certificado n8n (correo + Drive) incluyendo la URL del carné.
      emitirCarnetYCertificado(afiliado.id, aprobadoPor).catch((err) => {
        logger.warn(`[Afiliado.aprobar] Carné/certificado falló: ${err?.message || err}`);
      });

      // Afiliaciones públicas (Veolia/Convenio): disparar de inmediato el workflow
      // n8n de correo de aprobación en vez de esperar su polling de 5 min.
      if (afiliado.origen === 'VEOLIA' || afiliado.origen === 'CONVENIO') {
        notificarAprobacionPublica(afiliado.id).catch(() => {});
      }
    }

    res.json({ success: true, message: 'Registro aprobado exitosamente', data: afiliado });
  } catch (error) {
    next(error);
  }
}

async function rechazar(req, res, next) {
  try {
    const { motivo } = req.body;
    const afiliado = await afiliadoService.rechazarAfiliado(req.params.id, motivo, req.usuario.id);
    res.json({ success: true, message: 'Registro rechazado', data: afiliado });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /:id/anular — anula una afiliación ya aprobada. Requiere motivo.
 * Notifica al cliente (WhatsApp + correo n8n) y define el destino del recibo.
 */
async function anular(req, res, next) {
  try {
    const { motivo, notificar } = req.body || {};
    if (!motivo || String(motivo).trim() === '') {
      throw new AppError('El motivo de anulación es obligatorio', 400);
    }
    const { afiliado } = await afiliadoService.anularAfiliado(
      req.params.id, String(motivo).trim(), req.usuario.id
    );

    const anuladoPor = [req.usuario?.nombre, req.usuario?.apellido]
      .filter(Boolean).join(' ').trim() || `user:${req.usuario?.id || 'desconocido'}`;
    // Fire-and-forget: avisar al cliente (WhatsApp + correo n8n). Se omite cuando
    // la anulación es para RETOMA (notificar === false): es una corrección interna,
    // no una cancelación real, así que no se molesta al cliente.
    if (notificar !== false) {
      emitirNotificacionAnulacion(afiliado, String(motivo).trim(), anuladoPor).catch((err) => {
        logger.warn(`[Afiliado.anular] Notificación falló: ${err?.message || err}`);
      });
    }

    res.json({ success: true, message: 'Afiliación anulada exitosamente', data: afiliado });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /:id/desistir — el cliente desiste de una afiliación PENDIENTE. Requiere
 * motivo. No toca el recibo. Envía al afiliado un correo de confirmación del
 * desistimiento (workflow n8n, fire-and-forget).
 */
async function desistir(req, res, next) {
  try {
    const { motivo } = req.body || {};
    if (!motivo || String(motivo).trim() === '') {
      throw new AppError('El motivo del desistimiento es obligatorio', 400);
    }
    const { afiliado } = await afiliadoService.desistirAfiliado(
      req.params.id, String(motivo).trim(), req.usuario.id
    );
    // Correo al afiliado confirmando el desistimiento (workflow n8n). Fire-and-forget.
    notificarDesistimiento(afiliado.id).catch(() => {});
    res.json({ success: true, message: 'Desistimiento registrado', data: afiliado });
  } catch (error) {
    next(error);
  }
}

async function rechazarParcial(req, res, next) {
  try {
    const { motivo, beneficiarioIds } = req.body;
    if (!Array.isArray(beneficiarioIds) || beneficiarioIds.length === 0) {
      throw new AppError('Debe enviar al menos un beneficiarioId', 400);
    }
    const afiliado = await afiliadoService.rechazarBeneficiarios(
      req.params.id, beneficiarioIds, motivo, req.usuario.id
    );

    res.json({ success: true, message: 'Beneficiarios inactivados', data: afiliado });
  } catch (error) {
    next(error);
  }
}

// ── Reenvío ───────────────────────────────────────────────────────────────────

async function reenviar(req, res, next) {
  try {
    const body = { ...req.body };

    // Cargar el origen del afiliado para decidir el flujo
    const afiliadoActual = await Afiliado.findByPk(req.params.id, {
      attributes: ['id', 'origen']
    });
    if (!afiliadoActual) throw new AppError('Afiliado no encontrado', 404);

    // OTP obligatorio solo para correcciones de origen público (Veolia,
    // convenios, empresarial público) hechas SIN sesión: son clientes externos
    // sin JWT y el hash por sí solo no alcanza como control de acceso. Si hay un
    // usuario autenticado (p.ej. el asesor diligenciando la corrección), la
    // sesión es el control y NO se exige OTP, cualquiera sea el origen/canal.
    const esPublico = esOrigenPublico(afiliadoActual) && !req.usuario;

    if (esPublico) {
      const { otp } = body;
      if (!otp) throw new AppError('Se requiere el código OTP para reenviar', 400);
      if (!otpStore.verify(`reenvio:${req.params.id}`, otp)) {
        return res.status(401).json({ success: false, message: 'Código OTP inválido o expirado' });
      }
    }

    // Eliminar otp del body antes de pasarlo al servicio (si vino)
    delete body.otp;
    extractFiles(req, body);
    const result = await afiliadoService.reenviarAfiliacion(req.params.id, body, req.usuario);

    // Notificación Google Chat para toda corrección reenviada (Veolia y Asesor).
    // Fire-and-forget — si el chat falla no rompe la respuesta al cliente.
    notificarCorreccionVeolia(result);

    res.json({ success: true, message: 'Afiliación reenviada para aprobación', data: result });
  } catch (error) {
    next(error);
  }
}

// ── OTP Consulta pública ──────────────────────────────────────────────────────

/**
 * POST /afiliados/consulta/solicitar-otp
 * Genera y envía OTP al celular del afiliado encontrado por documento.
 */
async function solicitarOtp(req, res, next) {
  try {
    const { numeroDocumento } = req.body;
    if (!numeroDocumento) throw new AppError('Número de documento requerido', 400);

    const afiliado = await afiliadoService.getAfiliadoByDocumento(numeroDocumento);
    if (!afiliado) throw new AppError('No se encontró un afiliado con ese número de documento', 404);

    const otp = generarOtp();
    otpStore.set(numeroDocumento, otp);

    await sendOTP(afiliado.celular, otp, 'Consulta de afiliado Serfunorte');

    res.json({
      success: true,
      celularMasked: maskPhone(afiliado.celular)
    });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /afiliados/consulta/verificar-otp
 * Valida el OTP e retorna los datos del afiliado si es correcto.
 */
async function verificarOtp(req, res, next) {
  try {
    const { numeroDocumento, otp } = req.body;
    if (!numeroDocumento || !otp) throw new AppError('Documento y OTP son requeridos', 400);

    const valid = otpStore.verify(numeroDocumento, otp);
    if (!valid) {
      return res.status(401).json({ success: false, message: 'Código incorrecto o expirado' });
    }

    const afiliado = await afiliadoService.getAfiliadoByDocumento(numeroDocumento);
    if (!afiliado) throw new AppError('Afiliado no encontrado', 404);

    // Trazabilidad
    afiliadoService.registrarConsulta(
      afiliado.id,
      req.usuario?.id || null,
      'Consulta verificada con OTP'
    ).catch(() => {});

    res.json({ success: true, data: afiliado });
  } catch (error) {
    next(error);
  }
}

/**
 * PUT /afiliados/:id/datos-contacto
 * Actualiza solo campos de contacto editables por el afiliado.
 */
async function actualizarDatosContacto(req, res, next) {
  try {
    const result = await afiliadoService.actualizarDatosContacto(
      req.params.id,
      req.body,
      req.usuario?.id || null
    );
    res.json({ success: true, message: 'Datos de contacto actualizados', data: result });
  } catch (error) {
    next(error);
  }
}

// ── OTP Reenvío ───────────────────────────────────────────────────────────────

/**
 * POST /afiliados/:id/solicitar-otp-reenvio
 * Genera y envía OTP al celular del afiliado para confirmar el reenvío.
 */
async function solicitarOtpReenvio(req, res, next) {
  try {
    const afiliado = await afiliadoService.getAfiliadoById(req.params.id);
    if (!afiliado) throw new AppError('Afiliado no encontrado', 404);

    const otp = generarOtp();
    otpStore.set(`reenvio:${afiliado.id}`, otp);

    await sendOTP(afiliado.celular, otp, 'Reenvío de afiliación Serfunorte');

    res.json({
      success: true,
      celularMasked: maskPhone(afiliado.celular)
    });
  } catch (error) {
    next(error);
  }
}

// ── Beneficiarios (consulta pública) ─────────────────────────────────────────

async function consultarPorDocumento(req, res, next) {
  try {
    const afiliado = await afiliadoService.getAfiliadoByDocumento(req.params.numerodocumento);
    if (!afiliado) throw new AppError('Afiliado no encontrado', 404);
    afiliadoService.registrarConsulta(
      afiliado.id, req.usuario?.id || null,
      `Consulta por documento: ${req.params.numerodocumento}`
    ).catch(() => {});
    res.json({ success: true, data: afiliado });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/afiliados/buscar/:numeroDocumento
 * Búsqueda interna usada por el formulario de registro cuando el asesor
 * quiere precargar los datos personales de un cliente recurrente.
 *
 * - Devuelve 200 con data=null si no hay coincidencias (en vez de 404)
 *   para que la UI muestre un toast info sin tratar como error.
 * - Retorna el afiliado MÁS RECIENTE con ese documento (orden por createdAt DESC).
 * - Registra la consulta en trazabilidad.
 */
async function buscarPorDocumento(req, res, next) {
  try {
    const { numeroDocumento } = req.params;
    // Se pasa req.usuario para aplicar whereConFiltroAsesor: un asesor sin
    // permiso ver_todas no debe ver afiliados de otro asesor. Si el afiliado
    // existe pero es de otro asesor, se responde igual que "sin coincidencias"
    // (mismo contrato de la UI) en vez de revelar que el registro existe.
    const afiliado = await afiliadoService.getAfiliadoByDocumento(numeroDocumento, req.usuario);
    if (!afiliado) {
      return res.json({ success: true, data: null, message: 'Sin coincidencias' });
    }
    afiliadoService.registrarConsulta(
      afiliado.id, req.usuario?.id || null,
      `Búsqueda en formulario por documento: ${numeroDocumento}`
    ).catch(() => {});
    res.json({ success: true, data: afiliado });
  } catch (error) {
    next(error);
  }
}

async function actualizarBeneficiariosConsulta(req, res, next) {
  try {
    const { beneficiarios = [] } = req.body;
    const result = await afiliadoService.actualizarBeneficiariosConsulta(
      req.params.id, beneficiarios, req.usuario?.id || null
    );
    res.json({ success: true, message: 'Beneficiarios actualizados', data: result });
  } catch (error) {
    next(error);
  }
}

async function getVeoliaUnidades(req, res, next) {
  try {
    const { VeoliaUnidadNegocio } = require('../models');
    const unidades = await VeoliaUnidadNegocio.findAll({
      where: { activo: 1 },
      attributes: ['id', 'nombre'],
      order: [['nombre', 'ASC']]
    });
    res.json({ success: true, data: unidades });
  } catch (err) {
    next(err);
  }
}

async function getTrazabilidad(req, res, next) {
  try {
    const registros = await afiliadoService.getTrazabilidad(req.params.id, req.usuario);
    // null = el afiliado no existe o no pasa whereConFiltroAsesor. Se responde
    // 404 (no 403) para no revelar a un asesor que el registro existe.
    if (registros === null) throw new AppError('Afiliado no encontrado', 404);
    res.json({ success: true, data: registros });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /afiliados/mis-del-dia
 * Retorna las afiliaciones del asesor logueado en un rango de fechas,
 * sin filtrar por estado (pendientes, aprobadas y rechazadas).
 * Query: ?fecha=YYYY-MM-DD | ?fechaDesde&fechaHasta
 */
async function getMisDelDia(req, res, next) {
  try {
    const { fecha, fechaDesde, fechaHasta } = req.query;
    const data = await afiliadoService.getMisDelDia(req.usuario, { fecha, fechaDesde, fechaHasta });
    // Incluir hash de corrección para los rechazados, igual que getRechazados
    const enriched = data.map(a => {
      const json = a.toJSON();
      if (a.rechazado || a.rechazadoParcial) {
        json.hash = a.hashCorreccion || encodeId(a.id);
      }
      return json;
    });
    res.json({ success: true, data: enriched });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /afiliados/legalizar
 * Marca un lote de afiliaciones como legalizadas con un número de planilla.
 * Body: { afiliadoIds: number[], numeroPlanilla: string }
 * Permiso: afiliaciones.legalizar
 */
async function legalizarAfiliaciones(req, res, next) {
  try {
    const { afiliadoIds, numeroPlanilla } = req.body;
    const result = await afiliadoService.legalizarAfiliaciones(
      afiliadoIds,
      req.usuario,
      numeroPlanilla
    );
    const msg = result.legalizados > 0
      ? `${result.legalizados} afiliación(es) legalizadas con planilla N° ${numeroPlanilla}`
      : 'Todas las afiliaciones seleccionadas ya estaban legalizadas';
    res.json({ success: true, message: msg, data: result });
  } catch (err) { next(err); }
}

/**
 * POST /api/afiliados/liquidacion-pdf
 * Genera y descarga el PDF de liquidación de las afiliaciones seleccionadas.
 * Body: { afiliadoIds: number[] }
 * Permiso: afiliaciones.ver_propias (el servicio filtra por asesorId)
 */
async function liquidacionPdf(req, res, next) {
  try {
    const { afiliadoIds } = req.body || {};

    // Calcula agregados + valida ownership y estado APROBADO
    const { afiliaciones, totales, valorAsistenciaEmpresarial } = await afiliadoService.calcularLiquidacion(
      afiliadoIds, req.usuario
    );

    // Cargar prefijo del asesor para el nombre del archivo
    const asesor = await Usuario.findByPk(req.usuario.id, {
      attributes: ['id', 'nombre', 'apellido', 'prefijo_recibo']
    });
    const prefijo = asesor?.prefijo_recibo || 'GEN';

    // Nombre con timestamp local (YYYYMMDD-HHmm)
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
    const fileName = `liquidacion-${prefijo}-${stamp}.pdf`;

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);

    await pdfService.generarLiquidacionPDF(
      afiliaciones,
      totales,
      asesor ? asesor.toJSON() : { nombre: '', apellido: '', prefijo_recibo: prefijo },
      res,
      { valorAsistenciaEmpresarial }
    );
  } catch (err) { next(err); }
}

/**
 * POST /api/afiliados/liquidacion-pdf-admin
 * Descarga el PDF de liquidación SIN marcar 'liquidado' (solo lectura).
 * Solo administradores (permiso afiliaciones.ver_todas / super_admin).
 */
async function liquidacionPdfAdmin(req, res, next) {
  try {
    const { afiliadoIds } = req.body || {};
    const { afiliaciones, totales, valorAsistenciaEmpresarial } = await afiliadoService.calcularLiquidacion(
      afiliadoIds, req.usuario, { soloLectura: true }
    );

    const asesor = await Usuario.findByPk(req.usuario.id, {
      attributes: ['id', 'nombre', 'apellido', 'prefijo_recibo']
    });
    const prefijo = asesor?.prefijo_recibo || 'ADMIN';
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
    const fileName = `liquidacion-admin-${stamp}.pdf`;

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);

    await pdfService.generarLiquidacionPDF(
      afiliaciones,
      totales,
      asesor ? asesor.toJSON() : { nombre: '', apellido: '', prefijo_recibo: prefijo },
      res,
      { valorAsistenciaEmpresarial }
    );
  } catch (err) { next(err); }
}

/**
 * POST /api/afiliados/:id/regenerar-certificado
 * Re-emite el certificado (carné WhatsApp + correo + Drive) de una afiliación
 * aprobada, dejando el motivo en trazabilidad. Reutiliza emitirCarnetYCertificado.
 * Permiso: afiliaciones.aprobar (super_admin incluido).
 */
async function regenerarCertificado(req, res, next) {
  try {
    const motivo = String(req.body?.motivo || '').trim();
    if (!motivo) {
      return next(new AppError('El motivo es requerido', 400));
    }

    const afiliado = await Afiliado.findByPk(req.params.id);
    if (!afiliado) {
      return next(new AppError('Afiliado no encontrado', 404));
    }
    if (Number(afiliado.estadoRegistro) !== 1) {
      return next(new AppError('Solo se puede regenerar el certificado de afiliaciones aprobadas', 400));
    }
    if (afiliado.anulado) {
      return next(new AppError('La afiliación está anulada', 400));
    }

    await Trazabilidad.create({
      afiliadoId: afiliado.id,
      tipo: 'REGENERACION_CERTIFICADO',
      descripcion: motivo,
      usuarioId: req.usuario.id
    });

    // Re-emisión completa (carné WhatsApp + certificado por correo + Drive), fire-and-forget.
    // Se pasa el NOMBRE del usuario como `aprobadoPor` (igual que el flujo de
    // aprobación) para que el certificado no muestre un id numérico.
    const aprobadoPor = [req.usuario?.nombre, req.usuario?.apellido]
      .filter(Boolean).join(' ').trim() || `user:${req.usuario?.id || 'desconocido'}`;
    emitirCarnetYCertificado(afiliado.id, aprobadoPor).catch((err) => {
      logger.warn(`[RegenerarCertificado] Falló la re-emisión del afiliado ${afiliado.id}: ${err.message || err}`);
    });

    res.json({ success: true, message: 'Regeneración de certificado iniciada' });
  } catch (error) {
    next(error);
  }
}

module.exports = {
  create,
  createPublico,
  createPublicoConvenio,
  createPublicoConvenioInvitacion,
  getPublicoEmpresa,
  cotizarPublicoEmpresa,
  createPublicoEmpresa,
  getAll,
  getById,
  getByHash,
  getPendientes,
  getAprobados,
  reenviarFirma,
  validarFirma,
  reenviarCarnetsMascotas,
  buildPublicPdfUrl,
  obtenerCarnetBase,
  captionCarnet,
  aprobar,
  rechazar,
  rechazarParcial,
  anular,
  desistir,
  regenerarCertificado,
  getRechazados,
  getAnulados,
  reenviar,
  solicitarOtp,
  verificarOtp,
  actualizarDatosContacto,
  solicitarOtpReenvio,
  consultarPorDocumento,
  buscarPorDocumento,
  actualizarBeneficiariosConsulta,
  getTrazabilidad,
  getVeoliaUnidades,
  getMisDelDia,
  legalizarAfiliaciones,
  liquidacionPdf,
  liquidacionPdfAdmin,
  planoExcel,
  carnet,
  carnetMascota
};

/**
 * GET /api/afiliados/:id/plano-excel
 * Genera y descarga el plano de póliza en formato Excel (.xlsx).
 * Permiso: afiliaciones.aprobar
 */
async function planoExcel(req, res, next) {
  try {
    const { id } = req.params;
    const fileName = `plano-afiliado-${id}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    await excelService.generarPlanoExcel(Number(id), res);
    res.end();
  } catch (err) { next(err); }
}

/**
 * GET /api/afiliados/:id/carnet
 * Genera y devuelve el PNG del carné digital del afiliado. Útil para validar
 * el diseño sin re-aprobar. El mismo carné se envía automáticamente en la
 * aprobación (WhatsApp + n8n correo/Drive).
 */
async function carnet(req, res, next) {
  try {
    const afiliado = await Afiliado.findByPk(Number(req.params.id));
    if (!afiliado) throw new AppError('Afiliado no encontrado', 404);
    const base   = await obtenerCarnetBase();
    const carnetInfo = await pdfService.generarCarnetImagen(afiliado.toJSON(), base);
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Content-Disposition', `inline; filename="carnet-${afiliado.numeroDocumento}.png"`);
    require('fs').createReadStream(carnetInfo.filePath).pipe(res);
  } catch (err) { next(err); }
}

/**
 * GET /api/afiliados/:id/carnet-mascota  (preview, NO envía WhatsApp)
 * Devuelve el PNG del carné de la mascota en el índice ?i (default 0).
 * Útil para validar el diseño antes/después de aprobar.
 */
async function carnetMascota(req, res, next) {
  try {
    const afiliado = await Afiliado.findByPk(Number(req.params.id));
    if (!afiliado) throw new AppError('Afiliado no encontrado', 404);
    const mascotas = await Beneficiario.findAll({
      where: { afiliadoId: afiliado.id, tipoBeneficiario: 'MASCOTA' },
      order: [['id', 'ASC']]
    });
    if (!mascotas.length) throw new AppError('Esta afiliación no tiene mascotas', 404);
    const i = Math.min(Math.max(parseInt(req.query.i, 10) || 0, 0), mascotas.length - 1);
    const base = await obtenerCarnetMascotaBase();
    const info = await pdfService.generarCarnetMascotaImagen(mascotas[i].toJSON(), afiliado.toJSON(), base);
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Content-Disposition', `inline; filename="carnet-mascota-${mascotas[i].id}.png"`);
    require('fs').createReadStream(info.filePath).pipe(res);
  } catch (err) { next(err); }
}
