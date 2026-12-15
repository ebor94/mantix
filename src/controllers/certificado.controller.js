// ============================================
// src/controllers/certificado.controller.js
// Endpoint: POST /api/certificados/generar
// Genera certificado de afiliacion exequial en PDF (stream binario)
// ============================================

const PDFDocument = require('pdfkit');
const fs = require('fs');
const path = require('path');
const axios = require('axios');
const { Afiliado, Beneficiario, Usuario, ContratoValor, Tarifa, Seguro, Trazabilidad } = require('../models');
const AppError = require('../utils/AppError');

const LOGO_PATH = path.join(__dirname, '../../assets/logoConv.png');
const CABECERA_URL = 'https://losolivoscucuta.com/difusiones/img/cabecera%20olivos.png';
const PIE_URL = 'https://losolivoscucuta.com/difusiones/img/pie%20de%20pagina.png';

// Cache con TTL de 5 minutos — permite actualizar las imágenes remotas sin reiniciar.
const imgCache = new Map();   // url -> { buf, ts }
const TTL_MS   = 5 * 60 * 1000;

async function obtenerImagenRemota(url, label) {
  const cached = imgCache.get(url);
  if (cached && (Date.now() - cached.ts) < TTL_MS) return cached.buf;
  try {
    const response = await axios.get(url, { responseType: 'arraybuffer', timeout: 8000 });
    const buf = Buffer.from(response.data);
    imgCache.set(url, { buf, ts: Date.now() });
    return buf;
  } catch (err) {
    console.error(`No se pudo descargar imagen ${label || url}:`, err.message);
    // Si hay versión en caché (aunque expirada) la usamos como fallback
    return cached ? cached.buf : null;
  }
}

const tipoBeneficiarioLabel = (tipo) => {
  if (tipo === 'ADICIONAL') return 'Adicional';
  if (tipo === 'DE_LEY') return 'Beneficiario';
  return tipo || '';
};

// Tipo de solicitud del beneficiario (columna del certificado)
const tipoSolicitudLabel = (estado) => ({
  INGRESO:       'Ingreso',
  ACTUALIZACION: 'Actualización',
  RETIRO:        'Retiro',
  TRASLADO:      'Traslado'
}[estado] || estado || '');

// ── Helpers de formato ─────────────────────────────────────────────────────
const formatFecha = (fecha) => {
  if (!fecha) return '';
  const d = new Date(fecha);
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
};

const formatMoneda = (valor) => {
  if (valor === null || valor === undefined) return '$ 0';
  return '$ ' + Number(valor).toLocaleString('es-CO', { maximumFractionDigits: 0 });
};

const nombreCompleto = (p) => [p.primerNombre, p.segundoNombre, p.primerApellido, p.segundoApellido]
  .filter(Boolean).join(' ').toUpperCase();

const calcularEdad = (fechaNac) => {
  if (!fechaNac) return '';
  const hoy = new Date();
  const nac = new Date(fechaNac);
  let edad = hoy.getFullYear() - nac.getFullYear();
  const m = hoy.getMonth() - nac.getMonth();
  if (m < 0 || (m === 0 && hoy.getDate() < nac.getDate())) edad--;
  return edad;
};

const productoComercial = (producto) => {
  const mapa = {
    'VERDE': 'PLAN VERDE',
    'INTEGRAL': 'PLAN INTEGRAL',
    'CENS': 'PLAN CENS'
  };
  return mapa[producto] || 'PLAN EXEQUIAL';
};

// ── Controlador ────────────────────────────────────────────────────────────
async function generar(req, res, next) {
  let doc;
  try {
    const { afiliadoId } = req.body || {};

    if (!afiliadoId) {
      return next(new AppError('afiliadoId es requerido', 400));
    }

    const afiliado = await Afiliado.findByPk(afiliadoId);
    if (!afiliado) {
      return next(new AppError(`Afiliado ${afiliadoId} no encontrado`, 404));
    }

    const beneficiarios = await Beneficiario.findAll({
      where: { afiliadoId, activo: 1 },
      order: [['parentesco', 'ASC']]
    });

    // Cuando el asegurado principal se registró como beneficiario (caso
    // "diferente al contratante"), sus datos personales son los del TITULAR
    // del certificado. Se extrae para pintarlo arriba y se excluye de la lista
    // de beneficiarios. Producto/Grupo/Canal siguen viniendo del afiliado
    // (son datos del plan, no de la persona).
    const aseguradoPrincipal = beneficiarios.find(b => b.parentesco === 'ASEGURADO PRINCIPAL');
    const titular = aseguradoPrincipal || afiliado;
    // Las mascotas (tipoBeneficiario MASCOTA) van en su propia sección, no en la
    // tabla de beneficiarios.
    const mascotas = beneficiarios.filter(b => b.tipoBeneficiario === 'MASCOTA');
    const beneficiariosLista = beneficiarios.filter(b =>
      b !== aseguradoPrincipal && b.tipoBeneficiario !== 'MASCOTA'
    );

    const contrato = await ContratoValor.findOne({
      where: { afiliadoId },
      include: [{ model: Tarifa, as: 'tarifa' }]
    });

    const seguros = await Seguro.findAll({
      where: { afiliadoId },
      order: [['nombre', 'ASC']]
    });

    // Motivo de la última regeneración de certificado (si la hubo): se imprime
    // en Observaciones para dejar constancia de por qué se re-emitió. En la
    // emisión original no existe este registro, así que no muestra nada.
    const ultimaRegeneracion = await Trazabilidad.findOne({
      where: { afiliadoId, tipo: 'REGENERACION_CERTIFICADO' },
      order: [['createdAt', 'DESC']]
    });
    const motivoRegeneracion = ultimaRegeneracion?.descripcion
      ? String(ultimaRegeneracion.descripcion).trim()
      : null;

    let nombreAsesor = '';
    if (afiliado.asesorId) {
      const asesor = await Usuario.findByPk(afiliado.asesorId);
      if (asesor) {
        nombreAsesor = `${asesor.nombre || ''} ${asesor.apellido || ''}`.trim().toUpperCase();
      }
    }

    doc = new PDFDocument({
      size: 'A4',
      margin: 40,
      info: {
        Title: `Certificado Afiliacion - ${afiliado.numeroDocumento}`,
        Author: 'Serfunorte Los Olivos',
        Subject: 'Certificado de Afiliacion Exequial'
      }
    });

    const nombreArchivo = `certificado_${afiliado.numeroDocumento}_${Date.now()}.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${nombreArchivo}"`);
    doc.pipe(res);

    // ── ENCABEZADO / PIE DE PAGINA (imagenes remotas, render en cada pagina) ──
    // Cabecera: 767x148 -> a 515px de ancho queda ~99px de alto. Top: y=10.
    // Pie:      772x115 -> a 515px de ancho queda ~77px de alto. Bottom: y=740.
    const cabeceraBuffer = await obtenerImagenRemota(CABECERA_URL, 'Cabecera Olivos');
    const pieBuffer = await obtenerImagenRemota(PIE_URL, 'Pie de Pagina Olivos');

    const drawCabecera = () => {
      if (!cabeceraBuffer) return;
      try {
        doc.image(cabeceraBuffer, 0, 0, { width: 595 });
      } catch (e) {
        console.error('Error insertando cabecera:', e.message);
      }
    };

    const drawPie = () => {
      if (!pieBuffer) return;
      try {
        doc.image(pieBuffer, 40, 740, { width: 515 });
      } catch (e) {
        console.error('Error insertando pie:', e.message);
      }
    };

    // pageAdded NO se dispara para la primera pagina, asi que hay que dibujar manual.
    // Las paginas siguientes (manuales o por overflow) si lo disparan.
    doc.on('pageAdded', () => { drawCabecera(); drawPie(); });
    drawCabecera();
    drawPie();

    // ── TÍTULO CERTIFICADO ─────────────────────────────────────────────────
    doc.fontSize(10).font('Helvetica-Bold').fillColor('black');
    doc.text('SERFUNORTE – LOS OLIVOS',            40, 122, { width: 515, align: 'center' });
    doc.text('CÚCUTA',                              40, 135, { width: 515, align: 'center' });
    doc.text('NIT. 800254697-5',                   40, 148, { width: 515, align: 'center' });
    doc.text('CERTIFICADO DE AFILIACIÓN EXEQUIAL', 40, 161, { width: 515, align: 'center' });

    let y = 178;

    // ── CABECERA: PUNTO DE VENTA / TIPO / CONTRATO ─────────────────────────
    doc.fontSize(8).font('Helvetica-Bold').fillColor('black');
    doc.text('Punto de Venta:', 40, y);
    doc.font('Helvetica').text(afiliado.sucursal || 'CUCUTA', 130, y);
    doc.font('Helvetica-Bold').text('Tipo de Negocio:', 280, y);
    doc.font('Helvetica').text(afiliado.novedad || 'NUEVO', 360, y);
    doc.font('Helvetica-Bold').text('N° Contrato:', 430, y);
    doc.font('Helvetica').text(afiliado.numeroContrato || '', 490, y, { width: 65 });

    y += 15;
    doc.font('Helvetica-Bold').text('Fecha Expedición:', 40, y);
    doc.font('Helvetica').text(formatFecha(new Date()), 130, y);
    doc.font('Helvetica-Bold').text('Vigencia Desde:', 230, y);
    doc.font('Helvetica').text(formatFecha(afiliado.vigenciaDesde), 310, y);
    doc.font('Helvetica-Bold').text('Vigencia Hasta:', 410, y);
    doc.font('Helvetica').text(formatFecha(afiliado.vigenciaHasta), 490, y);

    y += 25;

    // ── INFORMACION DEL CONTRATANTE ────────────────────────────────────────
    doc.rect(40, y, 515, 16).fill('#cbcfd2');
    doc.fontSize(10).font('Helvetica-Bold').fillColor('black')
      .text('INFORMACIÓN DEL CONTRATANTE', 0, y + 3, { align: 'center' });
    y += 20;

    doc.fontSize(9).fillColor('black');
    doc.font('Helvetica-Bold').text('Documento:', 40, y);
    doc.font('Helvetica').text(`${afiliado.tipoDocumento} ${afiliado.numeroDocumento}`, 110, y);
    doc.font('Helvetica-Bold').text('Nombre Completo:', 240, y);
    doc.font('Helvetica').text(nombreCompleto(afiliado), 340, y, { width: 215 });

    y += 18;
    doc.font('Helvetica-Bold').text('Dirección:', 40, y);
    doc.font('Helvetica').text(afiliado.direccion || '', 100, y, { width: 250 });
    doc.font('Helvetica-Bold').text('Teléfono:', 380, y);
    doc.font('Helvetica').text(afiliado.celular || '', 430, y);

    y += 15;
    doc.font('Helvetica-Bold').text('Departamento:', 40, y);
    doc.font('Helvetica').text(afiliado.departamento || '', 120, y);
    doc.font('Helvetica-Bold').text('Municipio:', 230, y);
    doc.font('Helvetica').text(afiliado.ciudad || '', 290, y);
    doc.font('Helvetica-Bold').text('Barrio:', 400, y);
    doc.font('Helvetica').text(afiliado.barrio || '', 440, y);

    y += 15;
    doc.font('Helvetica-Bold').text('Correo Electrónico:', 40, y);
    doc.font('Helvetica').text(afiliado.email || '', 130, y);

    y += 20;

    // ── INFORMACION DEL TITULAR ────────────────────────────────────────────
    doc.rect(40, y, 515, 16).fill('#cbcfd2');
    doc.fontSize(10).font('Helvetica-Bold').fillColor('black')
      .text('INFORMACIÓN DEL TITULAR', 0, y + 3, { align: 'center' });
    y += 20;

    doc.fontSize(9).fillColor('black');
    doc.font('Helvetica-Bold').text('Documento:', 40, y);
    doc.font('Helvetica').text(`${titular.tipoDocumento} ${titular.numeroDocumento}`, 110, y);
    doc.font('Helvetica-Bold').text('Nombre Completo:', 240, y);
    doc.font('Helvetica').text(nombreCompleto(titular), 340, y, { width: 215 });

    y += 18;
    doc.font('Helvetica-Bold').text('Fecha Nacimiento:', 40, y);
    doc.font('Helvetica').text(formatFecha(titular.fechaNacimiento), 135, y);
    doc.font('Helvetica-Bold').text('Edad:', 220, y);
    doc.font('Helvetica').text(String(titular.edad || calcularEdad(titular.fechaNacimiento)), 255, y);
    doc.font('Helvetica-Bold').text('Género:', 300, y);
    doc.font('Helvetica').text(titular.sexo || '', 345, y);
    doc.font('Helvetica-Bold').text('Producto:', 380, y);
    doc.font('Helvetica').text(productoComercial(afiliado.producto), 430, y);

    y += 15;
    doc.font('Helvetica-Bold').text('Grupo:', 40, y);
    doc.font('Helvetica').text(afiliado.grupo || '', 90, y);
    doc.font('Helvetica-Bold').text('Canal:', 280, y);
    doc.font('Helvetica').text(afiliado.canal || '', 320, y);

    y += 15;
    doc.font('Helvetica-Bold').text('Fecha de vinculación:', 40, y);
    doc.font('Helvetica').text(formatFecha(afiliado.vigenciaDesde), 155, y);

    y += 20;

    // ── INFORMACION DE AFILIADOS (BENEFICIARIOS) ───────────────────────────
    doc.rect(40, y, 515, 16).fill('#cbcfd2');
    doc.fontSize(10).font('Helvetica-Bold').fillColor('black')
      .text('INFORMACIÓN DE AFILIADOS', 0, y + 3, { align: 'center' });
    y += 20;

    if (beneficiariosLista.length > 0) {
      doc.fontSize(8).font('Helvetica-Bold').fillColor('black');
      doc.rect(40, y, 515, 15).fillColor('#f0f0f0').fill();
      doc.fillColor('black');
      doc.text('Documento', 44, y + 4);
      doc.text('Nombres', 122, y + 4);
      doc.text('F. Nac.', 232, y + 4);
      doc.text('Edad', 272, y + 4);
      doc.text('Gén.', 296, y + 4);
      doc.text('Parentesco', 320, y + 4);
      doc.text('Tipo', 380, y + 4);
      doc.text('Solicitud', 432, y + 4);
      y += 15;

      doc.font('Helvetica').fontSize(7.5);
      for (const ben of beneficiariosLista) {
        const nombre     = nombreCompleto(ben);
        const parentesco = ben.parentesco || '';
        // Altura de la fila según la celda más alta (nombre/parentesco pueden envolver)
        const hNombre = doc.heightOfString(nombre,     { width: 108 });
        const hParent = doc.heightOfString(parentesco, { width: 58 });
        const rowH    = Math.max(12, hNombre, hParent) + 6; // +6 de respiro entre filas

        if (y + rowH > 730) {
          doc.addPage();
          y = 120;
        }
        doc.text(`${ben.tipoDocumento || ''} ${ben.numeroDocumento || ''}`.trim(), 44, y, { width: 76 });
        doc.text(nombre, 122, y, { width: 108 });
        doc.text(formatFecha(ben.fechaNacimiento), 232, y, { width: 38 });
        doc.text(String(ben.edad || calcularEdad(ben.fechaNacimiento) || ''), 272, y, { width: 20 });
        doc.text(ben.genero || '', 296, y, { width: 22 });
        doc.text(parentesco, 320, y, { width: 58 });
        doc.text(tipoBeneficiarioLabel(ben.tipoBeneficiario), 380, y, { width: 50 });
        doc.text(tipoSolicitudLabel(ben.estado), 432, y, { width: 120 });
        y += rowH;
      }
    } else {
      doc.fontSize(9).font('Helvetica-Oblique').fillColor('gray')
        .text('Sin beneficiarios registrados', 40, y, { align: 'center', width: 515 });
      y += 15;
    }

    y += 10;

    // ── INFORMACIÓN DE MASCOTAS ────────────────────────────────────────────
    if (mascotas.length > 0) {
      if (y > 680) { doc.addPage(); y = 120; }
      doc.rect(40, y, 515, 16).fill('#cbcfd2');
      doc.fontSize(10).font('Helvetica-Bold').fillColor('black')
        .text('INFORMACIÓN DE MASCOTAS', 0, y + 3, { align: 'center' });
      y += 20;

      doc.fontSize(8).font('Helvetica-Bold').fillColor('black');
      doc.rect(40, y, 515, 15).fillColor('#f0f0f0').fill();
      doc.fillColor('black');
      doc.text('Nombre', 44, y + 4);
      doc.text('Raza', 140, y + 4);
      doc.text('Especie', 222, y + 4);
      doc.text('Sexo', 280, y + 4);
      doc.text('Color', 332, y + 4);
      doc.text('F. Nac.', 404, y + 4);
      doc.text('Valor', 462, y + 4);
      y += 15;

      doc.font('Helvetica').fontSize(8);
      for (const m of mascotas) {
        if (y + 16 > 730) { doc.addPage(); y = 120; }
        const sexo = m.genero === 'M' ? 'MACHO' : (m.genero === 'F' ? 'HEMBRA' : '');
        doc.text((m.primerApellido || '').toUpperCase(), 44, y, { width: 92 });
        doc.text((m.primerNombre || '').toUpperCase(), 140, y, { width: 78 });
        doc.text(m.parentesco || '', 222, y, { width: 55 });
        doc.text(sexo, 280, y, { width: 50 });
        doc.text((m.color || '').toUpperCase(), 332, y, { width: 68 });
        doc.text(formatFecha(m.fechaNacimiento), 404, y, { width: 55 });
        doc.text(formatMoneda(m.valorPorPersona), 462, y, { width: 60 });
        y += 14;
      }
      y += 10;

      // Fotos de las mascotas (se reutiliza documentoUrl como foto). Solo JPG/PNG.
      const uploadsDir = process.env.UPLOAD_PATH
        ? path.resolve(process.env.UPLOAD_PATH)
        : path.join(__dirname, '../../uploads');
      const conFoto = mascotas.filter(m => m.documentoUrl && /\.(jpe?g|png)$/i.test(m.documentoUrl));
      if (conFoto.length > 0) {
        if (y + 110 > 740) { doc.addPage(); y = 120; }
        let x = 44;
        for (const m of conFoto) {
          const fp = path.join(uploadsDir, m.documentoUrl);
          try {
            if (!fs.existsSync(fp)) continue;
            if (x + 90 > 555) { x = 44; y += 108; }
            if (y + 100 > 760) { doc.addPage(); y = 120; x = 44; }
            doc.image(fp, x, y, { fit: [80, 80], align: 'center' });
            doc.fontSize(7).font('Helvetica').fillColor('black')
              .text((m.primerApellido || '').toUpperCase(), x, y + 82, { width: 80, align: 'center' });
            x += 95;
          } catch (e) { /* imagen inválida: se omite */ }
        }
        y += 100;
      }
    }

    // ── SERVICIOS ADICIONALES ──────────────────────────────────────────────
    if (y > 700) { doc.addPage(); y = 120; }

    doc.rect(40, y, 515, 16).fill('#cbcfd2');
    doc.fontSize(10).font('Helvetica-Bold').fillColor('black')
      .text('SERVICIOS ADICIONALES', 0, y + 3, { align: 'center' });
    y += 20;

    if (afiliado.asistenciaFueraDeCasa === 'SI') {
      doc.fontSize(9).font('Helvetica-Bold').fillColor('black')
        .text(`${nombreCompleto(afiliado)} - AFILIADO PRINCIPAL`, 40, y);
      y += 15;
      doc.font('Helvetica').text('Asistencia fuera de casa', 40, y);
      doc.text('Con servicio', 450, y);
      y += 15;
    }

    y += 10;

    // ── SEGUROS ────────────────────────────────────────────────────────────
    const nCuotas = Math.max(1, Number((contrato && contrato.nCuotas) || 1));
    if (seguros.length > 0) {
      if (y > 680) { doc.addPage(); y = 120; }
      doc.rect(40, y, 515, 16).fill('#cbcfd2');
      doc.fontSize(10).font('Helvetica-Bold').fillColor('black')
        .text('SEGUROS DEL TITULAR', 0, y + 3, { align: 'center' });
      y += 20;

      doc.fontSize(8).font('Helvetica-Bold').fillColor('black');
      doc.rect(40, y, 515, 15).fillColor('#f0f0f0').fill();
      doc.fillColor('black');
      doc.text('Seguro', 45, y + 4);
      doc.text('Valor Asegurado', 200, y + 4);
      doc.text('Prima Anual', 340, y + 4);
      doc.text(`Aporte/Cuota (${nCuotas})`, 450, y + 4);
      y += 15;

      doc.font('Helvetica').fontSize(8.5);
      for (const s of seguros) {
        if (y > 720) { doc.addPage(); y = 120; }
        const primaAnual = Number(s.prima || 0);
        const aporteCuota = primaAnual / nCuotas;
        doc.text(s.nombre || '', 45, y);
        doc.text(formatMoneda(s.monto), 200, y);
        doc.text(formatMoneda(primaAnual), 340, y);
        doc.text(formatMoneda(aporteCuota), 450, y);
        y += 13;
      }
      y += 10;
    }

    // ── DETALLE COSTO ANUAL ────────────────────────────────────────────────
    const tarifa = contrato && contrato.tarifa ? contrato.tarifa : null;
    const valorPlan = Number((contrato && contrato.valorPlanExequial) || (tarifa && tarifa.valorBase) || 0);
    const valorAdicionales = Number((contrato && contrato.valorAdicionales) || 0);
    const valorMascotas = Number((contrato && contrato.valorMascotas) || 0);
    const valorAsistencia = afiliado.asistenciaFueraDeCasa === 'SI' && tarifa ? Number(tarifa.valorAsistencia || 0) : 0;
    // La prima viene ANUAL; se distribuye en `nCuotas` para el cobro por cuota.
    const totalSegurosAnual = seguros.reduce((acc, s) => acc + Number(s.prima || 0), 0);

    // Salto de página para TODO el bloque (encabezado + filas + divisor + totales
    // + texto legal), de modo que no se solape con la imagen del pie (y=740).
    let filasDetalle = 1;
    if (valorAdicionales > 0)  filasDetalle++;
    if (valorMascotas > 0)     filasDetalle++;
    if (valorAsistencia > 0)   filasDetalle++;
    if (totalSegurosAnual > 0) filasDetalle++;
    const altoDetalle = 20 + filasDetalle * 15 + 13 + 25 + 75; // + texto legal (~4 líneas)
    if (y + altoDetalle > 720) { doc.addPage(); y = 120; }

    doc.rect(40, y, 515, 16).fill('#cbcfd2');
    doc.fontSize(10).font('Helvetica-Bold').fillColor('black')
      .text('DETALLE COSTO ANUAL', 0, y + 3, { align: 'center' });
    y += 20;

    doc.fontSize(9).fillColor('black');

    doc.font('Helvetica-Bold').text(`PLAN ${productoComercial(afiliado.producto)} - TITULAR`, 40, y);
    doc.font('Helvetica').text(formatMoneda(valorPlan), 450, y);
    y += 15;

    if (valorAdicionales > 0) {
      const numAdic = beneficiarios.filter(b => b.tipoBeneficiario === 'ADICIONAL').length;
      doc.font('Helvetica-Bold').text(`BENEFICIARIOS ADICIONALES${numAdic > 0 ? ' (' + numAdic + ')' : ''}`, 40, y);
      doc.font('Helvetica').text(formatMoneda(valorAdicionales), 450, y);
      y += 15;
    }

    if (valorMascotas > 0) {
      const numMasc = mascotas.length;
      doc.font('Helvetica-Bold').text(`MASCOTAS${numMasc > 0 ? ' (' + numMasc + ')' : ''}`, 40, y);
      doc.font('Helvetica').text(formatMoneda(valorMascotas), 450, y);
      y += 15;
    }

    if (valorAsistencia > 0) {
      doc.font('Helvetica-Bold').text('ASISTENCIA FUERA DE CASA', 40, y);
      doc.font('Helvetica').text(formatMoneda(valorAsistencia), 450, y);
      y += 15;
    }

    if (totalSegurosAnual > 0) {
      doc.font('Helvetica-Bold').text('SEGUROS', 40, y);
      doc.font('Helvetica').text(formatMoneda(totalSegurosAnual), 450, y);
      y += 15;
    }

    y += 5;
    doc.moveTo(40, y).lineTo(555, y).strokeColor('#cbcfd2').lineWidth(0.5).stroke();
    y += 8;

    // ── Total y modalidad ────────────────────────────────────────────────
    doc.fontSize(9).fillColor('black');
    const periodicidad = (contrato && contrato.periodicidad) || afiliado.formaPago || 'MENSUAL';
    // Total Anual = suma de los conceptos mostrados. Si contrato.valorTotal ya
    // incluye los seguros, usar ese; de lo contrario, sumar manualmente.
    const valorContratoTotal = Number((contrato && contrato.valorTotal) || 0);
    const sumaConceptos = valorPlan + valorAdicionales + valorMascotas + valorAsistencia + totalSegurosAnual;
    const valorTotal = valorContratoTotal >= sumaConceptos ? valorContratoTotal : sumaConceptos;
    const valorCuota = Number((contrato && contrato.valorCuota) || (valorTotal / nCuotas) || 0);

    doc.font('Helvetica-Bold').text('Periodicidad:', 40, y);
    doc.font('Helvetica').text(periodicidad, 115, y);
    doc.font('Helvetica-Bold').text('Total Anual:', 230, y);
    doc.font('Helvetica').text(formatMoneda(valorTotal), 305, y);
    doc.font('Helvetica-Bold').text('Valor Cuota:', 410, y);
    doc.font('Helvetica').text(formatMoneda(valorCuota), 480, y);

    y += 25;

    // ── TEXTO LEGAL ────────────────────────────────────────────────────────
    const tieneSinergia    = seguros.some(s => s.nombre && s.nombre.toUpperCase().includes('SINERGIA OP'));
    const tieneSolicanasta = seguros.some(s => s.nombre && s.nombre.toUpperCase().includes('SOLICANASTA'));
    const sinSeguros       = seguros.length === 0;

    const formas = [];
    if (tieneSinergia)              formas.push('Forma SO-01-03-12 04/2021');
    if (tieneSolicanasta || sinSeguros) formas.push('Forma PEX-SO-03-30 03/2021');
    const formaRef = formas.join(' y ');

    const textoLegal = `El contratante declara que ha leído, analizado, revisado y comprendido a cabalidad las Condiciones Generales y las cláusulas contenidas en la ${formaRef}, así como la asesoría brindada, aceptándolas en su integridad. El presente certificado hace parte integral del contrato de previsión exequial adquirido con SERFUNORTE LOS OLIVOS y se encuentra sujeto a las disposiciones contenidas en dicho documento.`;

    doc.fontSize(8).font('Helvetica').fillColor('black')
      .text(textoLegal, 40, y, { width: 515, align: 'justify' });

    y = doc.y + 12;

    // ── DECLARACIONES (SARLAFT / habeas data / PEP / ley 2300) ──────────────
    if (y > 560) { doc.addPage(); y = 120; }

    const origenesSel = String(afiliado.origenRecursos || '')
      .split(',').map(s => s.trim().toUpperCase()).filter(Boolean);
    const marca = (cond) => (cond ? '[X]' : '[ ]');
    const esPepSi = String(afiliado.esPep || 'NO').toUpperCase() === 'SI';

    doc.rect(40, y, 515, 16).fill('#cbcfd2');
    doc.fontSize(10).font('Helvetica-Bold').fillColor('black')
      .text('DECLARACIONES', 0, y + 3, { align: 'center' });
    y += 22;

    doc.fontSize(8).font('Helvetica').fillColor('black');
    doc.text('Declaro que conozco los derechos que me asisten como titular de la información personal, los cuales podré consultar en la política de tratamiento de datos personales de SERFUNORTE LOS OLIVOS en www.cucuta.losolivos.co', 40, y, { width: 515, align: 'justify' });
    y = doc.y + 8;

    doc.text('Declaro que mis recursos no provienen de ninguna actividad considerada ilícita por la normatividad colombiana y provienen de:', 40, y, { width: 515, align: 'justify' });
    y = doc.y + 4;
    doc.font('Helvetica-Bold').text(
      `SALARIO ${marca(origenesSel.includes('SALARIO'))}     COMERCIO ${marca(origenesSel.includes('COMERCIO'))}     RENTA ${marca(origenesSel.includes('RENTA'))}     PENSION ${marca(origenesSel.includes('PENSION'))}`,
      40, y, { width: 515 }
    );
    y = doc.y + 8;

    doc.font('Helvetica-Bold').text(
      `Es usted una persona expuesta políticamente:     SI ${marca(esPepSi)}     NO ${marca(!esPepSi)}`,
      40, y, { width: 515 }
    );
    y = doc.y + 6;

    if (String(afiliado.pepVinculoFamiliar || 'NO').toUpperCase() === 'SI') {
      doc.font('Helvetica').text(
        `Vínculo familiar hasta segundo grado que sea PEP — Nombre: ${afiliado.pepNombre || '—'} · Cargo: ${afiliado.pepCargo || '—'} · Entidad: ${afiliado.pepEntidad || '—'}`,
        40, y, { width: 515, align: 'justify' }
      );
      y = doc.y + 6;
    }

    doc.fontSize(7).font('Helvetica-Oblique').fillColor('black').text(
      'PERSONA EXPUESTA POLÍTICAMENTE (PEP): I) las personas expuestas políticamente —conforme al decreto 1674 de 2016—, II) los representantes legales de organizaciones internacionales y III) las personas que gozan de reconocimiento público. Se entiende por persona políticamente expuesta los individuos que desempeñan o han desempeñado funciones públicas destacadas como jefes de estado, políticos de alta jerarquía, funcionarios gubernamentales, judiciales o militares de alta jerarquía, altos ejecutivos (directores y gerentes) de empresas sociales, industriales y comerciales del estado y de sociedades de economía mixta, unidades administrativas especiales, y funcionarios de importantes partidos políticos.',
      40, y, { width: 515, align: 'justify' }
    );
    y = doc.y + 8;

    doc.fontSize(8).font('Helvetica').fillColor('black').text(
      'Autorizo de manera previa y expresa a cofuneraria los olivos y terceros autorizados por esta, a la recolección, almacenamiento de mis datos personales para las finalidades que describen en la autorización de tratamiento de datos personales y a la contactabilidad de la que trata la ley 2300 de 2023 todo lo cual forma parte integral del presente plan.',
      40, y, { width: 515, align: 'justify' }
    );
    y = doc.y + 12;

    // ── OBSERVACIONES ──────────────────────────────────────────────────────
    if (afiliado.observaciones) {
      if (y > 660) { doc.addPage(); y = 120; }
      doc.fontSize(8).font('Helvetica-Bold').fillColor('black').text('Observaciones:', 40, y);
      y = doc.y + 3;
      doc.font('Helvetica').text(afiliado.observaciones, 40, y, { width: 515, align: 'justify' });
      y = doc.y + 12;
    }

    // ── MOTIVO DE REGENERACIÓN ─────────────────────────────────────────────
    if (motivoRegeneracion) {
      if (y > 660) { doc.addPage(); y = 120; }
      doc.fontSize(8).font('Helvetica-Bold').fillColor('black').text('Motivo de regeneración:', 40, y);
      y = doc.y + 3;
      doc.font('Helvetica').text(motivoRegeneracion, 40, y, { width: 515, align: 'justify' });
      y = doc.y + 12;
    }

    // ── ASESOR ─────────────────────────────────────────────────────────────
    if (y > 700) { doc.addPage(); y = 120; }

    doc.fontSize(9).font('Helvetica-Bold').fillColor('black').text('Asesor:', 40, y);
    doc.font('Helvetica').text(nombreAsesor || 'Asesor Serfunorte', 90, y, { width: 400 });

    doc.end();
  } catch (error) {
    console.error('Error generando certificado:', error);
    if (!res.headersSent) {
      return next(error);
    }
    try { doc && doc.end(); } catch (_) {}
    try { res.end(); } catch (_) {}
  }
}

module.exports = { generar };
