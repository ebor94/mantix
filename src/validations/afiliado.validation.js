const Joi = require('joi');

// ── Esquema de beneficiario ───────────────────────────────────
const beneficiarioSchema = Joi.object({
  tipoBeneficiario: Joi.string().valid('DE_LEY', 'ADICIONAL', 'MASCOTA').required()
    .messages({ 'any.only': 'Tipo de beneficiario debe ser DE_LEY, ADICIONAL o MASCOTA' }),

  parentesco: Joi.string().valid(
    'ABUELASTRO (A)', 'ABUELO (A)', 'AHIJADO (A)', 'ASEGURADO PRINCIPAL',
    'BISABUELO (A)', 'BISNIETO (A)', 'COMPAÑERO (A)', 'CONYUGE',
    'CUÑADO (A)', 'EX-ESPOSO (A)', 'HERMANASTRO (A)', 'HERMANO (A)',
    'HERMANO CON INCAPACIDAD', 'HIJASTRO (A)', 'HIJO (A)', 'HIJO ADOPTIVO',
    'HIJO CON INCAPACIDAD', 'MADRASTRA', 'MADRE', 'MADRINA',
    'NIETO (A)', 'OTRO', 'PADRASTRO', 'PADRE', 'PADRINO',
    'PRIMO (A)', 'PROTEGIDO (A)', 'SERVICIO DOMESTICO (A)', 'SOBRINO (A)',
    'SUEGRASTRO', 'SUEGRO (A)', 'TIO (A)', 'YERNO/NUERA',
    // Mascotas: el parentesco es la especie.
    'PERRO', 'GATO', 'HAMSTER', 'CONEJO', 'PEZ'
  ).required()
    .messages({ 'any.only': 'Parentesco no válido' }),

  genero: Joi.string().valid('M', 'F').allow('', null),

  // Color: solo mascotas. Declarado para que stripUnknown no lo elimine.
  color: Joi.string().allow('', null).trim(),

  valorPorPersona: Joi.number().min(0).allow(null),

  tipoDocumento: Joi.string().valid('CC', 'TI', 'CE', 'PA', 'NIT', 'PPT', 'ADT', 'RC').required()
    .messages({ 'any.only': 'Tipo de documento no válido' }),

  // Mascota (tipoBeneficiario MASCOTA): el documento es la figura ADT, así que
  // no exige el patrón de 5-20 dígitos (puede venir '0' o vacío). Resto: 5-20 díg.
  numeroDocumento: Joi.when('tipoBeneficiario', {
    is: 'MASCOTA',
    then: Joi.string().allow('', null).trim(),
    otherwise: Joi.string().pattern(/^\d{5,20}$/).required().trim()
      .messages({ 'string.pattern.base': 'Número de documento debe tener entre 5 y 20 dígitos' })
  }),

  primerApellido: Joi.string().max(80).required().trim()
    .messages({ 'string.empty': 'Primer apellido es obligatorio' }),
  segundoApellido: Joi.string().max(80).allow('', null).trim(),
  primerNombre: Joi.string().max(80).required().trim()
    .messages({ 'string.empty': 'Primer nombre es obligatorio' }),
  segundoNombre: Joi.string().max(80).allow('', null).trim(),

  fechaNacimiento: Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).required()
    .messages({ 'string.pattern.base': 'Fecha de nacimiento debe tener formato YYYY-MM-DD' }),
  edad: Joi.number().integer().min(0).max(150).required(),

  estado: Joi.string().valid('ACTUALIZACION', 'RETIRO', 'INGRESO', 'TRASLADO').required()
    .messages({ 'any.only': 'Estado debe ser ACTUALIZACION, RETIRO, INGRESO o TRASLADO' }),

  // ── Campos opcionales que ya existen en BD ──
  // Sin esto, stripUnknown:true del middleware Joi los elimina del payload
  // antes de llegar al controller (y se pierde el documentoUrl al corregir).
  documentoUrl:  Joi.string().max(500).allow('', null).optional(),
  documentoReversoUrl: Joi.string().max(500).allow('', null).optional(),
  activo:        Joi.alternatives()
                   .try(Joi.boolean(), Joi.number().valid(0, 1))
                   .optional(),
  motivoRechazo: Joi.string().allow('', null).optional(),
  // id / afiliadoId solo vienen en correcciones; se ignoran en bulkCreate
  // pero deben pasar la validación para no ser eliminados silenciosamente.
  id:            Joi.number().integer().positive().optional(),
  afiliadoId:    Joi.number().integer().positive().optional()
});

// ── Esquema de seguro ─────────────────────────────────────────
const seguroSchema = Joi.object({
  nombre: Joi.string().valid(
    'SOLICANASTA',
    'Acc. Personales Opción 1M-100Aux',
    'Acc. Personales Opción 2M-100Aux',
    'Acc. Personales Opción 3M-100Aux',
    'Acc. Personales Opción 5M-300Aux',
    'SINERGIA OP 1',
    'SINERGIA OP 2',
    'SINERGIA OP 3',
    'SOLIENVIDA'
  ).required()
    .messages({ 'any.only': 'Nombre de seguro no válido' }),
  monto: Joi.number().positive().required()
    .messages({ 'number.positive': 'El monto del seguro debe ser positivo' }),
  prima: Joi.number().min(0).default(0)
});

// ── Esquema del contrato / valor ──────────────────────────────
const contratoSchema = Joi.object({
  tarifaId: Joi.number().integer().positive().allow(null),
  valorPlanExequial: Joi.number().min(0).default(0),
  valorAdicionales:  Joi.number().min(0).default(0),
  valorAsistencia:   Joi.number().min(0).default(0),
  valorSeguros:      Joi.number().min(0).default(0),
  valorMascotas:     Joi.number().min(0).default(0),
  valorTotal:        Joi.number().min(0).default(0),
  periodicidad: Joi.string()
    .valid('MENSUAL', 'ANUAL', 'TRIMESTRAL', 'SEMESTRAL', 'SEMANAL')
    .default('MENSUAL'),
  nCuotas:    Joi.number().integer().min(1).default(1),
  valorCuota: Joi.number().min(0).default(0)
});

// ── Esquema principal afiliado ────────────────────────────────
const createAfiliadoSchema = Joi.object({
  // Datos de solicitud
  sucursal: Joi.string()
    .valid('CUCUTA', 'PAMPLONA', 'OCAÑA', 'SARAVENA', 'ARAUCA', 'TAME', 'CRISTO REY', 'ARAUQUITA')
    .allow('', null),
  novedad: Joi.string().valid('NUEVO', 'CAMBIO', 'TRASLADO', 'ACTUALIZACION', 'TRASLADO_COMPETENCIA', 'TRASLADO_CANAL').allow('', null),
  vigenciaDesde: Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).allow('', null),
  vigenciaHasta: Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).allow('', null),

  // Identificación
  tipoDocumento: Joi.string().valid('CC', 'TI', 'CE', 'PA', 'NIT', 'PPT').required()
    .messages({ 'any.only': 'Tipo de documento no válido' }),
  numeroDocumento: Joi.string().pattern(/^\d{5,15}$/).required().trim()
    .messages({ 'string.pattern.base': 'Número de documento debe tener entre 5 y 15 dígitos' }),
  primerApellido: Joi.string().max(80).required().trim()
    .messages({ 'string.empty': 'Primer apellido es obligatorio' }),
  segundoApellido: Joi.string().max(80).allow('', null).trim(),
  primerNombre: Joi.string().max(80).required().trim()
    .messages({ 'string.empty': 'Primer nombre es obligatorio' }),
  segundoNombre: Joi.string().max(80).allow('', null).trim(),
  fechaNacimiento: Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).required()
    .messages({ 'string.pattern.base': 'Fecha de nacimiento debe tener formato YYYY-MM-DD' }),
  edad: Joi.number().integer().min(0).max(150).required(),
  sexo: Joi.string().valid('F', 'M', 'X').required()
    .messages({ 'any.only': 'Sexo debe ser F, M o X' }),
  estadoCivil: Joi.string()
    .valid('SOLTERO', 'CASADO', 'UNION_LIBRE', 'DIVORCIADO', 'VIUDO', 'SEPARADO').required()
    .messages({ 'any.only': 'Estado civil no válido' }),

  // Contacto
  celular: Joi.string().pattern(/^\d{7,15}$/).required()
    .messages({ 'string.pattern.base': 'Celular debe tener entre 7 y 15 dígitos' }),
  celularTieneWhatsapp: Joi.alternatives()
    .try(Joi.boolean(), Joi.number().valid(0, 1), Joi.string().valid('0', '1', 'true', 'false'))
    .default(false),
  celular2: Joi.string().pattern(/^\d{7,15}$/).allow('', null)
    .messages({ 'string.pattern.base': 'Celular 2 debe tener entre 7 y 15 dígitos' }),
  email: Joi.string().email().allow('', null)
    .messages({ 'string.email': 'Email no tiene formato válido' }),

  // Ubicación
  departamento: Joi.string().max(80).allow('', null).trim(),
  ciudad: Joi.string().max(80).allow('', null).trim(),
  barrio: Joi.string().max(120).allow('', null).trim(),
  direccion: Joi.string().max(200).allow('', null).trim(),

  // Empresa
  nit: Joi.string().max(20).allow('', null).trim(),
  nombreEmpresa: Joi.string().max(200).allow('', null).trim(),
  empresaId: Joi.number().integer().positive().allow(null),

  // Veolia
  unidadNegocio: Joi.string().max(300).allow('', null).trim(),
  planVeolia: Joi.string().valid('PLATINO', 'ORO').allow('', null),

  // Convenio empresarial.
  // Hace falta declararlo porque el middleware de validación usa stripUnknown:
  // el formulario de corrección reenvía el payload completo de la afiliación
  // (incluido convenioId, que llegó al cargarla), y sin esta línea Joi lo
  // descartaría en silencio.
  //
  // Que esté aquí NO significa que el cliente pueda elegir su convenio: en el
  // alta lo fija el controlador desde el slug de la URL, y en el reenvío el
  // servicio lo toma de la base ignorando lo que venga en el cuerpo.
  convenioId: Joi.number().integer().positive().allow(null),

  // Comercial
  canal: Joi.string().valid('EMPRESARIAL', 'INDIVIDUAL', 'CENS').allow('', null)
    .messages({ 'any.only': 'Canal debe ser EMPRESARIAL, INDIVIDUAL o CENS' }),
  producto: Joi.string().valid('VERDE', 'INTEGRAL', 'CENS').allow('', null)
    .messages({ 'any.only': 'Producto debe ser VERDE, INTEGRAL o CENS' }),
  grupo: Joi.string()
    .valid('UNIPERSONAL', 'UNIPERSONAL_II', 'UNIFAMILIAR', 'BASICO', 'CENS_II', 'INDIVIDUAL', 'TRADICIONAL', 'UNIFAMILIAR_INDIV_II', 'BASICO_INDIV_II')
    .allow('', null)
    .messages({ 'any.only': 'Grupo no válido' }),
  asistenciaFueraDeCasa: Joi.string().valid('SI', 'NO').allow('', null),

  // Actividad económica
  actividadEconomica: Joi.string().max(200).allow('', null).trim(),
  ocupacion: Joi.string().max(150).allow('', null).trim(),
  codigoCiiu: Joi.string().max(10).allow('', null).trim(),
  origenRecursos: Joi.string().max(100).allow('', null).trim(),
  esPep: Joi.string().valid('SI', 'NO').allow('', null),
  pepVinculoFamiliar: Joi.string().valid('SI', 'NO').allow('', null),
  pepNombre: Joi.string().max(150).allow('', null).trim(),
  pepCargo: Joi.string().max(150).allow('', null).trim(),
  pepEntidad: Joi.string().max(150).allow('', null).trim(),
  // Sucursal de pago en caja: transitorio, va al recibo (no es columna de afiliado).
  sucursalPago: Joi.string().max(100).allow('', null).trim(),

  // Campos CENS — obligatorios cuando canal = 'CENS' (validación condicional)
  usuarioCens: Joi.when('canal', {
    is: 'CENS',
    then: Joi.string().max(80).required()
      .messages({ 'string.empty': 'Usuario CENS es obligatorio para canal CENS' }),
    otherwise: Joi.string().max(80).allow('', null)
  }),
  cicloEstrato: Joi.when('canal', {
    is: 'CENS',
    then: Joi.string().max(20).required()
      .messages({ 'string.empty': 'Ciclo/Estrato es obligatorio para canal CENS' }),
    otherwise: Joi.string().max(20).allow('', null)
  }),
  relacionPredio: Joi.when('canal', {
    is: 'CENS',
    then: Joi.string().valid('FAMILIAR', 'ARRENDADO', 'PROPIETARIO').required()
      .messages({ 'any.only': 'Relación con el predio es obligatoria para canal CENS' }),
    otherwise: Joi.string().valid('FAMILIAR', 'ARRENDADO', 'PROPIETARIO').allow('', null).empty('') // ← Esta línea convierte '' en null
    .default(null)
  }),

  // Observaciones
  observaciones: Joi.string().max(2000).allow('', null).trim(),

  // ── Primera cuota / soporte de pago ─────────────────────────
  formaPago: Joi.string()
    .valid('EFECTIVO', 'TRANSFERENCIA', 'CORRESPONSAL', 'POSFECHADO', 'PAGO_EN_CAJA', 'EFECTY', 'SUPER_GIROS')
    .allow('', null)
    .messages({ 'any.only': 'Forma de pago no válida' }),
  valorRecibido: Joi.number().min(0).allow(null),
  referenciaPago1: Joi.string().max(200).allow('', null).trim(),
  referenciaPago2: Joi.string().max(200).allow('', null).trim(),
  referenciaPago3: Joi.string().max(200).allow('', null).trim(),
  fechaPagoTentativa: Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).allow('', null),
  // soportePago, cedulaFrontal, cedulaReverso se inyectan en el controller desde
  // req.files cuando se sube un archivo nuevo. Pero también pueden venir en el
  // body como nombre ya subido (borrador recuperado / corrección sin re-subir);
  // se declaran para que stripUnknown no los elimine. extractFiles() los
  // sobrescribe después de Joi si llega un archivo nuevo.
  soportePago:         Joi.string().max(500).allow('', null).optional(),
  cedulaFrontal:       Joi.string().max(500).allow('', null).optional(),
  cedulaReverso:       Joi.string().max(500).allow('', null).optional(),
  contratoCompetencia: Joi.string().max(500).allow('', null).optional(),
  // Contratos de la competencia conservados (ya subidos). Los archivos nuevos
  // llegan por multipart y el controller los fusiona en este array.
  contratosCompetencia: Joi.array().items(Joi.string().max(500)).allow(null).optional(),

  // ── Afiliado diferente al contratante ───────────────────────
  diferenteAlContratante: Joi.number().integer().valid(0, 1).allow(null).default(0),

  // OTP de confirmación (reenvío de afiliación rechazada)
  otp: Joi.string().max(10).allow('', null),

  // Relaciones anidadas
  beneficiarios: Joi.array().items(beneficiarioSchema).min(0).default([]),
  seguros: Joi.array().items(seguroSchema).min(0).default([]),
  contrato: contratoSchema.default({})
});

// ── Esquema empresa (POST /empresas) ──────────────────────────
const createEmpresaSchema = Joi.object({
  nit: Joi.string().max(20).required().trim()
    .messages({ 'string.empty': 'NIT es obligatorio' }),
  nombre: Joi.string().max(200).required().trim()
    .messages({ 'string.empty': 'Nombre de empresa es obligatorio' })
});

module.exports = { createAfiliadoSchema, beneficiarioSchema, seguroSchema, createEmpresaSchema };
