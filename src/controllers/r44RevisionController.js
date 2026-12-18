// ============================================
// r44RevisionController — Dashboard de revisores
// GET   /api/r44/revisores/proveedores
// GET   /api/r44/revisores/proveedores/:id
// PATCH /api/r44/revisores/proveedores/:id/estado
// GET   /api/r44/revisores/estadisticas
// ============================================
const { Op } = require('sequelize');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { R44Proveedor, R44Revision, R44Documento, R44Usuario } = require('../models');
const { generarR44Pdf, cargarProveedorCompleto } = require('../services/r44Pdf');
const { archivarDocumentosEnDrive, notificarBienvenidaProveedor } = require('../services/n8nService');
const { carpetaProveedor } = require('../services/r44Carpeta');
const { quitarProteccionPdf } = require('../services/pdfDecrypt');

// Contraseña temporal legible (sin caracteres ambiguos) para cuentas creadas
// por el revisor. El proveedor la cambia al primer ingreso.
function generarPasswordTemporal() {
  const abc = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(10);
  let s = '';
  for (let i = 0; i < 10; i++) s += abc[bytes[i] % abc.length];
  return s;
}

// ── Formato R-44 en PDF ────────────────────────────────────
// Ruta en disco del PDF del formato R-44 de un proveedor.
function rutaR44Pdf(proveedor) {
  const dir = path.join(process.cwd(), 'uploads', 'r44', String(proveedor.id));
  return path.join(dir, `R-44_${proveedor.radicado || proveedor.id}.pdf`);
}

/**
 * Genera el PDF del formato R-44, lo guarda en disco y (opcionalmente) lo
 * sube a la carpeta del proveedor en Google Drive vía n8n.
 * Devuelve { ok, ruta, nombreArchivo } o { ok:false, error }.
 */
async function generarYArchivarR44(proveedorId, { archivar = true } = {}) {
  const proveedor = await cargarProveedorCompleto(proveedorId);
  if (!proveedor) return { ok: false, error: 'Proveedor no encontrado' };

  const buffer = await generarR44Pdf(proveedor);
  const ruta = rutaR44Pdf(proveedor);
  fs.mkdirSync(path.dirname(ruta), { recursive: true });
  fs.writeFileSync(ruta, buffer);

  if (archivar) {
    archivarDocumentosEnDrive({
      proveedorId: proveedor.id,
      anio: proveedor.anio_vinculacion || new Date().getFullYear(),
      carpeta: carpetaProveedor(proveedor),
      documentos: [{ tipo: 'formato_r44', ruta }],
    }).catch((e) => console.error('[r44-pdf] archivado en Drive falló:', e.message));
  }

  return { ok: true, ruta, nombreArchivo: path.basename(ruta) };
}

// ── Helpers plantilla SARLAFT ──────────────────────────────
// Deriva el sector económico (sección DANE CIIU Rev.4) a partir del código CIIU.
function sectorEconomico(ciiu) {
  if (!ciiu) return '';
  const div = parseInt(String(ciiu).replace(/\D/g, '').slice(0, 2), 10);
  if (!div) return '';
  const secciones = [
    [1, 3, 'Agricultura, ganadería, caza, silvicultura y pesca'],
    [5, 9, 'Explotación de minas y canteras'],
    [10, 33, 'Industrias manufactureras'],
    [35, 35, 'Suministro de electricidad, gas y aire acondicionado'],
    [36, 39, 'Distribución de agua; alcantarillado y gestión de residuos'],
    [41, 43, 'Construcción'],
    [45, 47, 'Comercio al por mayor y al por menor'],
    [49, 53, 'Transporte y almacenamiento'],
    [55, 56, 'Alojamiento y servicios de comida'],
    [58, 63, 'Información y comunicaciones'],
    [64, 66, 'Actividades financieras y de seguros'],
    [68, 68, 'Actividades inmobiliarias'],
    [69, 75, 'Actividades profesionales, científicas y técnicas'],
    [77, 82, 'Actividades de servicios administrativos y de apoyo'],
    [84, 84, 'Administración pública y defensa'],
    [85, 85, 'Educación'],
    [86, 88, 'Atención de la salud humana y asistencia social'],
    [90, 93, 'Actividades artísticas, de entretenimiento y recreación'],
    [94, 96, 'Otras actividades de servicios'],
    [97, 98, 'Actividades de los hogares como empleadores'],
    [99, 99, 'Organizaciones y entidades extraterritoriales'],
  ];
  const s = secciones.find(([a, b]) => div >= a && div <= b);
  return s ? s[2] : '';
}

const fechaCorta = (v) => (v ? new Date(v).toISOString().slice(0, 10) : '');

// Fila de la plantilla ADE (contrapartes) a partir de un proveedor
function filaAde(p) {
  const esPN = p.tipo_persona !== 'juridica';
  const nombresPN = [p.pn_primer_nombre, p.pn_otros_nombres].filter(Boolean).join(' ')
    || p.pn_nombre_completo || '';
  return {
    tipo_identificacion:   esPN ? (p.pn_tipo_documento || 'CC') : 'NIT',
    numero_identificacion: esPN ? (p.pn_numero_documento || '') : (p.pj_nit || ''),
    primer_apellido:       esPN ? (p.pn_primer_apellido || '') : '',
    segundo_apellido:      esPN ? (p.pn_segundo_apellido || '') : '',
    nombres:               esPN ? nombresPN : (p.pj_razon_social || ''),
    fecha_ingreso:         fechaCorta(p.created_at),
    telefono:              esPN ? (p.pn_telefono_domicilio || '') : (p.pj_telefono_fijo || ''),
    direccion:             esPN ? (p.pn_direccion_domicilio || '') : (p.pj_direccion || ''),
    activo:                'Sí',
    actividad_economica:   esPN ? (p.pn_actividad_economica || p.pn_ciiu || '')
                                : (p.pj_descripcion_actividad || p.pj_actividad_economica || ''),
    codigo_municipio:      p.municipio_codigo || '',
    email:                 esPN ? (p.pn_correo || '') : (p.pj_correo || ''),
    genero:                esPN ? (p.genero || '') : '',
    fecha_nacimiento:      esPN ? fechaCorta(p.pn_fecha_nacimiento) : '',
    estado_civil:          esPN ? (p.pn_estado_civil || '') : '',
    ocupacion:             esPN ? (p.pn_ocupacion || '') : '',
    sector_economico:      sectorEconomico(esPN ? p.pn_ciiu : p.pj_ciiu_principal),
  };
}

// Fila de la plantilla FINANCIERO a partir de un proveedor
function filaFinanciero(p) {
  const esPN = p.tipo_persona !== 'juridica';
  const f = p.financiero || {};
  return {
    nit:                 esPN ? (p.pn_numero_documento || '') : (p.pj_nit || ''),
    ingreso_principal:   f.ingresos_mensuales ?? f.total_ingresos_brutos ?? '',
    otros_ingresos:      f.otros_ingresos ?? '',
    egresos:             f.egresos_mensuales ?? '',
    activos:             f.total_activos ?? '',
    pasivos:             f.total_pasivos ?? '',
    fecha_actualizacion: fechaCorta(p.updated_at),
  };
}

// Trae los proveedores aprobados (por compras) con sus relaciones para la plantilla
async function proveedoresAprobados() {
  const { R44InfoFinanciera } = require('../models');
  return R44Proveedor.findAll({
    where: { estado: 'aprobado' },
    include: [{ model: R44InfoFinanciera, as: 'financiero' }],
    order: [['updated_at', 'DESC']],
  });
}

const r44RevisionController = {

  /**
   * GET /api/r44/revisores/proveedores
   * Lista de proveedores para el dashboard de revisión.
   * Query params: estado, busqueda, page, limit
   */
  async listar(req, res, next) {
    try {
      const { estado, busqueda, page = 1, limit = 20 } = req.query;
      const offset = (parseInt(page) - 1) * parseInt(limit);

      const where = {};
      if (estado) where.estado = estado;

      if (busqueda) {
        const q = `%${busqueda}%`;
        where[Op.or] = [
          { pj_razon_social:        { [Op.like]: q } },
          { pj_nit:                 { [Op.like]: q } },
          { pn_nombre_completo:     { [Op.like]: q } },
          { pn_numero_documento:    { [Op.like]: q } },
          { radicado:               { [Op.like]: q } },
        ];
      }

      const { count, rows } = await R44Proveedor.findAndCountAll({
        where,
        attributes: [
          'id','radicado','anio_vinculacion','tipo_persona','tipo_vinculacion','estado',
          'pj_razon_social','pj_nit','pj_municipio',
          'pn_nombre_completo','pn_numero_documento','pn_municipio_domicilio',
          'created_at',
        ],
        order: [['created_at', 'DESC']],
        limit: parseInt(limit),
        offset,
      });

      return res.json({
        ok: true,
        data: rows,
        meta: { total: count, page: parseInt(page), limit: parseInt(limit) },
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/r44/revisores/proveedores/:id
   * Detalle completo para el revisor.
   */
  async detalle(req, res, next) {
    try {
      const { R44RepresentanteLegal, R44Accionista, R44InfoFinanciera,
              R44RefBancaria, R44RefComercial, R44SarlaftDatos, R44Firma } = require('../models');

      const proveedor = await R44Proveedor.findByPk(req.params.id, {
        include: [
          { model: R44RepresentanteLegal, as: 'representante_legal' },
          { model: R44Accionista,         as: 'accionistas' },
          { model: R44InfoFinanciera,     as: 'financiero' },
          { model: R44RefBancaria,        as: 'referencias_bancarias' },
          { model: R44RefComercial,       as: 'referencias_comerciales' },
          { model: R44SarlaftDatos,       as: 'sarlaft' },
          { model: R44Firma,              as: 'firma',
            attributes: ['acepta_tratamiento','acepta_declaracion','fecha_firma','ip_firma',
                         'nombre_firmante','documento_firmante','ciudad_firma','firma_electronica'] },
          { model: R44Documento,          as: 'documentos',
            attributes: ['id','tipo_documento','nombre_archivo_original','mime_type','estado_extraccion','subido_at','drive_url'] },
          { model: R44Revision,           as: 'revision' },
        ],
      });

      if (!proveedor) {
        return res.status(404).json({ ok: false, error: 'Proveedor no encontrado' });
      }

      return res.json({ ok: true, data: proveedor });
    } catch (err) {
      next(err);
    }
  },

  /**
   * PATCH /api/r44/revisores/proveedores/:id/estado
   * Cambia el estado del proveedor y registra/actualiza la revisión.
   * Body: { estado, observaciones }
   */
  async actualizarEstado(req, res, next) {
    try {
      const revisor = req.r44Usuario;
      const { estado, observaciones } = req.body;
      const ESTADOS_VALIDOS = ['pendiente_revision','aprobado','rechazado','requiere_correccion'];

      if (!estado || !ESTADOS_VALIDOS.includes(estado)) {
        return res.status(400).json({ ok: false, error: `Estado inválido. Valores: ${ESTADOS_VALIDOS.join(', ')}` });
      }

      const proveedor = await R44Proveedor.findByPk(req.params.id);
      if (!proveedor) {
        return res.status(404).json({ ok: false, error: 'Proveedor no encontrado' });
      }

      const estadoAnterior = proveedor.estado;
      await proveedor.update({ estado });

      // Mapear estado del proveedor al ENUM de resultado_verificacion
      const resultadoMap = { aprobado: 'aceptado', rechazado: 'rechazado', pendiente_revision: 'pendiente', requiere_correccion: 'pendiente' };
      await R44Revision.upsert({
        proveedor_id:             proveedor.id,
        resultado_verificacion:   resultadoMap[estado] ?? 'pendiente',
        funcionario_verificacion: revisor.nombre || revisor.correo,
        fecha_verificacion:       new Date(),
        observaciones:            observaciones || null,
      });

      // Al aprobar: generar el formato R-44 en PDF y archivarlo en el Drive
      // del proveedor. Fire-and-forget: no bloquea la respuesta al revisor.
      if (estado === 'aprobado') {
        generarYArchivarR44(proveedor.id)
          .then((r) => { if (!r.ok) console.error('[r44-pdf] no generado:', r.error); })
          .catch((e) => console.error('[r44-pdf] error generando/archivando:', e.message));
      }

      return res.json({
        ok: true,
        data: {
          id: proveedor.id,
          radicado: proveedor.radicado,
          estado_anterior: estadoAnterior,
          estado_nuevo: estado,
          r44_pdf: estado === 'aprobado' ? 'generando' : null,
        },
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * PATCH /api/r44/revisores/proveedores/:id/datos
   * El revisor edita los campos del R-44 (identificación, representante legal,
   * financiero, referencias, SARLAFT) para validar/actualizar información.
   * Escribe en todas las tablas sin importar el estado. Rol: revisores/admin.
   * Body (nombres de columna directos): { proveedor, representante_legal,
   *   financiero, sarlaft, accionistas[], referencias_bancarias[], referencias_comerciales[] }
   */
  async editarProveedor(req, res, next) {
    const { sequelize, R44RepresentanteLegal, R44InfoFinanciera,
            R44RefBancaria, R44RefComercial, R44SarlaftDatos, R44Accionista } = require('../models');
    const t = await sequelize.transaction();
    try {
      const proveedor = await R44Proveedor.findByPk(req.params.id, { transaction: t });
      if (!proveedor) { await t.rollback(); return res.status(404).json({ ok: false, error: 'Proveedor no encontrado' }); }

      const body = req.body || {};
      const clean = (o) => {
        const r = {};
        for (const k in o) { let v = o[k]; if (v === '') v = null; r[k] = v; }
        return r;
      };
      const cols = (Model, extra = []) =>
        Object.keys(Model.rawAttributes).filter((k) => ![ 'id', 'proveedor_id', 'created_at', 'updated_at', ...extra ].includes(k));
      const pick = (o, allowed) => {
        const r = {};
        if (!o) return r;
        for (const k of allowed) if (Object.prototype.hasOwnProperty.call(o, k)) r[k] = o[k];
        return r;
      };

      // Proveedor (no se permite tocar id/usuario_id/radicado/estado)
      if (body.proveedor) {
        const permitidas = cols(R44Proveedor, ['usuario_id', 'radicado', 'estado']);
        await proveedor.update(clean(pick(body.proveedor, permitidas)), { transaction: t });
      }
      // Hijos hasOne: crear si no existen
      const upsertHijo = async (Model, datos) => {
        if (!datos) return;
        const [row] = await Model.findOrCreate({ where: { proveedor_id: proveedor.id }, transaction: t });
        await row.update(clean(pick(datos, cols(Model))), { transaction: t });
      };
      await upsertHijo(R44RepresentanteLegal, body.representante_legal);
      await upsertHijo(R44InfoFinanciera, body.financiero);
      await upsertHijo(R44SarlaftDatos, body.sarlaft);

      // Referencias (arrays): se reemplazan las existentes
      const reemplazarRefs = async (Model, arr, obligatorio) => {
        if (!Array.isArray(arr)) return;
        await Model.destroy({ where: { proveedor_id: proveedor.id }, transaction: t });
        const filas = arr
          .map((r, i) => ({ proveedor_id: proveedor.id, orden: i + 1, ...clean(pick(r, cols(Model, ['orden']))) }))
          .filter((r) => r[obligatorio]);
        if (filas.length) await Model.bulkCreate(filas, { transaction: t });
      };
      await reemplazarRefs(R44RefBancaria, body.referencias_bancarias, 'entidad');
      await reemplazarRefs(R44RefComercial, body.referencias_comerciales, 'empresa');
      await reemplazarRefs(R44Accionista, body.accionistas, 'razon_social_nombre');

      await t.commit();
      return res.json({ ok: true, message: 'Datos actualizados' });
    } catch (err) {
      await t.rollback();
      next(err);
    }
  },

  /**
   * POST /api/r44/revisores/proveedores/:proveedor_id/documentos
   * El revisor adjunta documentos (RUT, Cámara, Renta, Cédula) en nombre del
   * proveedor cuando este los envió por otro medio o la subida falló.
   * A diferencia del flujo del proveedor, NO cambia el estado ni dispara la
   * extracción con IA: solo guarda/reemplaza los archivos. Rol: revisores/admin.
   */
  async cargarDocumentos(req, res, next) {
    try {
      const { proveedor_id } = req.params;
      const files = req.files || {};
      const MAPA = { rut: 'rut', camara: 'camara_comercio', renta: 'declaracion_renta', cedula: 'cedula_rl' };

      const proveedor = await R44Proveedor.findByPk(proveedor_id);
      if (!proveedor) {
        return res.status(404).json({ ok: false, error: 'Proveedor no encontrado' });
      }

      const entradas = Object.entries(files).filter(([, arr]) => arr && arr.length);
      if (!entradas.length) {
        return res.status(400).json({ ok: false, error: 'No se adjuntó ningún documento' });
      }

      const pid = parseInt(proveedor_id, 10);
      const guardados = [];
      const paraDrive = [];
      for (const [fieldname, [file]] of entradas) {
        const tipoDB = MAPA[fieldname] || fieldname;
        // Quitar la protección del PDF (si la tiene) para que sea legible por la IA.
        if (file.mimetype === 'application/pdf') await quitarProteccionPdf(file.path);
        // Reemplazar: no hay índice único en (proveedor_id, tipo_documento),
        // así que se borra el existente de ese tipo antes de crear el nuevo.
        await R44Documento.destroy({ where: { proveedor_id: pid, tipo_documento: tipoDB } });
        await R44Documento.create({
          proveedor_id:            pid,
          tipo_documento:          tipoDB,
          nombre_archivo_original: file.originalname,
          nombre_archivo_storage:  file.filename,
          ruta_almacenamiento:     file.path,
          mime_type:               file.mimetype,
          tamano_bytes:            file.size,
          estado_extraccion:       'completado',
        });
        guardados.push(tipoDB);
        paraDrive.push({ tipo: fieldname, ruta: file.path });
      }

      // Archivar en la carpeta del proveedor en Google Drive (vía n8n), sin
      // bloquear la respuesta. Usa la misma carpeta que el flujo normal.
      archivarDocumentosEnDrive({
        proveedorId: pid,
        anio: proveedor.anio_vinculacion || new Date().getFullYear(),
        carpeta: carpetaProveedor(proveedor),
        documentos: paraDrive,
      }).catch((e) => console.error('[drive] archivado (revisor) falló:', e.message));

      return res.json({ ok: true, message: `Documentos cargados: ${guardados.join(', ')}`, tipos: guardados });
    } catch (err) {
      next(err);
    }
  },

  /**
   * POST /api/r44/revisores/proveedores/:proveedor_id/firma
   * El revisor adjunta la firma (imagen en base64) en nombre del proveedor
   * cuando este la envió por otro medio. Marca aceptación y fecha; NO cambia
   * el estado. Rol: revisores/admin.
   */
  async cargarFirma(req, res, next) {
    try {
      const { R44Firma, R44RepresentanteLegal } = require('../models');
      const { proveedor_id } = req.params;
      const { base64 } = req.body || {};
      if (!base64 || !String(base64).trim()) {
        return res.status(400).json({ ok: false, error: 'No se adjuntó ninguna imagen de firma' });
      }

      const proveedor = await R44Proveedor.findByPk(proveedor_id, {
        include: [{ model: R44RepresentanteLegal, as: 'representante_legal' }],
      });
      if (!proveedor) {
        return res.status(404).json({ ok: false, error: 'Proveedor no encontrado' });
      }

      // Nombre/documento del firmante (el PDF también tiene fallback).
      const esPN = proveedor.tipo_persona === 'natural';
      const rl = proveedor.representante_legal;
      const nombreFirmante = (rl && rl.nombres_apellidos) || (esPN ? proveedor.pn_nombre_completo : proveedor.pj_razon_social) || null;
      const docFirmante = (rl && rl.numero_documento) || (esPN ? proveedor.pn_numero_documento : proveedor.pj_nit) || null;

      const [firma] = await R44Firma.findOrCreate({ where: { proveedor_id: parseInt(proveedor_id, 10) } });
      await firma.update({
        firma_electronica:  base64,
        nombre_firmante:    firma.nombre_firmante || nombreFirmante,
        documento_firmante: firma.documento_firmante || docFirmante,
        acepta_tratamiento: true,
        acepta_declaracion: true,
        fecha_firma:        new Date(),
        ip_firma:           req.ip || req.headers['x-forwarded-for'] || null,
      });

      return res.json({ ok: true, message: 'Firma cargada correctamente' });
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/r44/revisores/documentos/:id/descargar
   * Sirve el archivo adjunto (RUT, Cámara, Renta, Cédula) desde disco.
   * Solo revisores/admin. Se muestra inline (PDF/imagen) en el navegador.
   */
  async descargarDocumento(req, res, next) {
    try {
      const doc = await R44Documento.findByPk(req.params.id);
      if (!doc) {
        return res.status(404).json({ ok: false, error: 'Documento no encontrado' });
      }
      const ruta = doc.ruta_almacenamiento;
      if (!ruta || !fs.existsSync(ruta)) {
        return res.status(404).json({ ok: false, error: 'El archivo no está disponible en el servidor' });
      }
      res.setHeader('Content-Type', doc.mime_type || 'application/octet-stream');
      res.setHeader('Content-Disposition',
        `inline; filename="${doc.nombre_archivo_original || ('documento_' + doc.id)}"`);
      fs.createReadStream(ruta).pipe(res);
    } catch (err) {
      next(err);
    }
  },

  /**
   * POST /api/r44/revisores/proveedores/:id/r44-pdf
   * (Re)genera el formato R-44 en PDF y lo sube al Drive del proveedor.
   * Botón manual del revisor. Espera a que el PDF quede en disco.
   */
  async generarR44(req, res, next) {
    try {
      const r = await generarYArchivarR44(req.params.id, { archivar: true });
      if (!r.ok) return res.status(404).json({ ok: false, error: r.error });
      return res.json({ ok: true, message: 'Formato R-44 generado y enviado a Drive', archivo: r.nombreArchivo });
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/r44/revisores/proveedores/:id/r44-pdf
   * Sirve el PDF del formato R-44 inline. Si aún no existe en disco lo
   * genera al vuelo (sin re-archivar en Drive).
   */
  async descargarR44(req, res, next) {
    try {
      const proveedor = await R44Proveedor.findByPk(req.params.id,
        { attributes: ['id', 'radicado', 'updated_at'] });
      if (!proveedor) return res.status(404).json({ ok: false, error: 'Proveedor no encontrado' });

      const ruta = rutaR44Pdf(proveedor);
      // Regenerar si no existe o si el proveedor se modificó después del último
      // PDF (así "Ver R-44" nunca muestra una versión desactualizada tras editar).
      let regenerar = !fs.existsSync(ruta);
      if (!regenerar) {
        try {
          const mtime = fs.statSync(ruta).mtime;
          if (proveedor.updated_at && new Date(proveedor.updated_at) > mtime) regenerar = true;
        } catch { regenerar = true; }
      }
      if (regenerar) {
        const r = await generarYArchivarR44(req.params.id, { archivar: false });
        if (!r.ok) return res.status(404).json({ ok: false, error: r.error });
      }
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="R-44_${proveedor.radicado || proveedor.id}.pdf"`);
      fs.createReadStream(ruta).pipe(res);
    } catch (err) {
      next(err);
    }
  },

  /**
   * POST /api/r44/revisores/proveedores/nuevo
   * El revisor de compras da de alta la cuenta de un proveedor y define si es
   * vinculación (nuevo) o actualización (preexistente). Genera una contraseña
   * temporal que el revisor entrega al proveedor. Rol: revisor_compras / admin.
   * Body: { nombre, email, tipo }  (tipo: 'vinculacion' | 'actualizacion')
   */
  async crearProveedorCuenta(req, res, next) {
    try {
      const { nombre, email, tipo } = req.body;
      if (!nombre || !email) {
        return res.status(400).json({ ok: false, error: 'Nombre y correo son obligatorios' });
      }
      const correo = String(email).trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(correo)) {
        return res.status(400).json({ ok: false, error: 'Correo inválido' });
      }
      // Por defecto actualización (la mayoría son proveedores preexistentes)
      const tipoNorm = tipo === 'vinculacion' ? 'vinculacion' : 'actualizacion';

      const existe = await R44Usuario.findOne({ where: { email: correo } });
      if (existe) {
        return res.status(409).json({ ok: false, error: 'El correo ya está registrado' });
      }

      const passwordTemporal = generarPasswordTemporal();
      const password_hash = await bcrypt.hash(passwordTemporal, 10);
      const usuario = await R44Usuario.create({
        nombre: String(nombre).trim(),
        email: correo,
        password_hash,
        rol: 'proveedor',
        preexistente: tipoNorm === 'actualizacion',
      });

      // Enviar el correo de bienvenida con los accesos (vía n8n). Si falla, la
      // cuenta ya quedó creada y el revisor entrega las credenciales manualmente.
      let correoEnviado = false;
      try {
        await notificarBienvenidaProveedor({
          nombre: usuario.nombre,
          email: usuario.email,
          password: passwordTemporal,
          tipo: tipoNorm,
        });
        correoEnviado = true;
      } catch (e) {
        console.error('[bienvenida] no se pudo enviar el correo:', e.message);
      }

      return res.status(201).json({
        ok: true,
        message: 'Cuenta de proveedor creada',
        data: {
          id: usuario.id,
          nombre: usuario.nombre,
          email: usuario.email,
          tipo: tipoNorm,
          password_temporal: passwordTemporal,
          correo_enviado: correoEnviado,
        },
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/r44/revisores/estadisticas
   * Resumen ejecutivo del módulo.
   */
  async estadisticas(req, res, next) {
    try {
      const { sequelize } = require('../models');
      const [rows] = await sequelize.query('SELECT * FROM v_r44_estadisticas LIMIT 1');
      return res.json({ ok: true, data: rows[0] ?? {} });
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/r44/revisores/indicadores
   * Indicadores para gerencia: agregados por año, estado y tipo de persona.
   */
  async indicadores(req, res, next) {
    try {
      const { sequelize } = require('../models');
      const [rows] = await sequelize.query(`
        SELECT COALESCE(anio_vinculacion, YEAR(created_at)) AS anio,
               estado,
               tipo_persona,
               COUNT(*) AS total
        FROM r44_proveedores
        GROUP BY COALESCE(anio_vinculacion, YEAR(created_at)), estado, tipo_persona
      `);

      const data = rows.map(r => ({
        anio: r.anio != null ? Number(r.anio) : null,
        estado: r.estado || 'sin_estado',
        tipo_persona: r.tipo_persona || 'sin_tipo',
        total: Number(r.total),
      }));

      const sum = (arr) => arr.reduce((s, x) => s + x.total, 0);
      const groupCount = (arr, key) => arr.reduce((m, x) => {
        const k = x[key];
        m[k] = (m[k] || 0) + x.total;
        return m;
      }, {});

      const total = sum(data);
      const por_estado = groupCount(data, 'estado');
      const por_anio = groupCount(data, 'anio');
      const por_tipo = groupCount(data, 'tipo_persona');

      // Universo real: todos los proveedores INSCRITOS en el portal (cuentas
      // activas), incluidos los que aún no iniciaron su formulario. Los
      // indicadores se calculan sobre esta base.
      const [[{ inscritos }]] = await sequelize.query(
        "SELECT COUNT(*) AS inscritos FROM r44_usuarios WHERE rol = 'proveedor' AND activo = 1"
      );
      const totalInscritos = Number(inscritos) || 0;
      const sinIniciar = Math.max(totalInscritos - total, 0);

      const anios = [...new Set(data.map(d => d.anio).filter(a => a != null))].sort((a, b) => b - a);

      const aprobados = por_estado['aprobado'] || 0;
      const rechazados = por_estado['rechazado'] || 0;
      const pendientes = por_estado['pendiente_revision'] || 0;
      const correccion = por_estado['requiere_correccion'] || 0;
      const en_proceso = (por_estado['borrador'] || 0)
        + (por_estado['documentos_cargados'] || 0)
        + (por_estado['extraccion_completada'] || 0);
      const decididos = aprobados + rechazados;

      return res.json({
        ok: true,
        data: {
          total,                   // proveedores con formulario (cualquier estado)
          inscritos: totalInscritos, // TODOS los inscritos en el portal
          sin_iniciar: sinIniciar,   // inscritos que aún no abrieron el formulario
          anios,
          por_estado,
          por_anio,
          por_tipo,
          matriz: data,            // [{anio, estado, tipo_persona, total}] para filtrar en el front
          kpis: {
            inscritos: totalInscritos,
            sin_iniciar: sinIniciar,
            aprobados,
            rechazados,
            pendientes,
            correccion,
            en_proceso,
            // % de aprobados sobre el total INSCRITO en el portal.
            tasa_aprobacion: totalInscritos ? Math.round((aprobados / totalInscritos) * 100) : null,
            // Tasa de aprobación clásica (solo sobre los ya decididos), por si se requiere.
            tasa_aprobacion_decididos: decididos ? Math.round((aprobados / decididos) * 100) : null,
          },
        },
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/r44/revisores/sarlaft
   * Plantilla SARLAFT (contrapartes ADE + financiero) de los proveedores
   * aprobados por compras. Rol: revisor_excelencia / admin.
   */
  async plantillaSarlaft(req, res, next) {
    try {
      const proveedores = await proveedoresAprobados();
      return res.json({
        ok: true,
        data: {
          ade: proveedores.map(filaAde),
          financiero: proveedores.map(filaFinanciero),
        },
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/r44/revisores/sarlaft/exportar
   * Descarga el .xlsx (hojas ADE y FINANCIERO) listo para subir al software de riesgos.
   */
  async exportarSarlaft(req, res, next) {
    try {
      const ExcelJS = require('exceljs');
      const proveedores = await proveedoresAprobados();
      const wb = new ExcelJS.Workbook();

      // ── Hoja ADE ──
      const ade = wb.addWorksheet('ADE');
      ade.mergeCells('A1:Q1');
      ade.getCell('A1').value = 'PLANTILLA ADE CON INFORMACION DE LAS CONTRAPARTES PARA SUBIR AL SOFTWARE DE RIESGOS SARLAFT';
      ade.getCell('A1').font = { bold: true };
      const adeHeaders = ['Tipo de identificación', 'Número de identificación', 'Primer apellido', 'Segundo apellido', 'Nombres', 'Fecha de ingreso(fecha de registro)', 'Teléfono', 'Dirección', 'Activo', 'Actividad económica', 'Código Municipio', 'EMail', 'Genero', 'FechaNacimiento', 'EstadoCivil', 'Ocupación', 'Sector Economico'];
      adeHeaders.forEach((h, i) => { ade.getCell(3, i + 1).value = h; });
      ade.getRow(3).font = { bold: true };
      proveedores.map(filaAde).forEach((r) => {
        ade.addRow([r.tipo_identificacion, r.numero_identificacion, r.primer_apellido, r.segundo_apellido, r.nombres, r.fecha_ingreso, r.telefono, r.direccion, r.activo, r.actividad_economica, r.codigo_municipio, r.email, r.genero, r.fecha_nacimiento, r.estado_civil, r.ocupacion, r.sector_economico]);
      });
      ade.columns.forEach((c) => { c.width = 20; });

      // ── Hoja FINANCIERO ──
      const fin = wb.addWorksheet('FINANCIERO');
      fin.mergeCells('A1:G1');
      fin.getCell('A1').value = 'PLANTILLA CON INFORMACION FINANCIERA DE LAS CONTRAPARTES PARA SUBIR AL SOFTWARE DE RIESGOS SARLAFT';
      fin.getCell('A1').font = { bold: true };
      const finHeaders = ['NIT', 'Ingreso Principal', 'Otros Ingresos', 'Egresos', 'Activos', 'Pasivos', 'Fecha Actualización'];
      finHeaders.forEach((h, i) => { fin.getCell(3, i + 1).value = h; });
      fin.getRow(3).font = { bold: true };
      proveedores.map(filaFinanciero).forEach((r) => {
        fin.addRow([r.nit, r.ingreso_principal, r.otros_ingresos, r.egresos, r.activos, r.pasivos, r.fecha_actualizacion]);
      });
      fin.columns.forEach((c) => { c.width = 20; });

      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', 'attachment; filename="plantilla_sarlaft.xlsx"');
      await wb.xlsx.write(res);
      res.end();
    } catch (err) {
      next(err);
    }
  },
};

module.exports = r44RevisionController;
