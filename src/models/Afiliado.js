// ============================================
// src/models/Afiliado.js - Modelo de Afiliados
// ============================================

module.exports = (sequelize, DataTypes) => {
  const Afiliado = sequelize.define('Afiliado', {
    id: {
      type: DataTypes.INTEGER.UNSIGNED,
      autoIncrement: true,
      primaryKey: true
    },

    // ── Datos de la solicitud ──────────────────────────────────
    sucursal: {
      type: DataTypes.ENUM('CUCUTA', 'PAMPLONA', 'OCAÑA', 'SARAVENA', 'ARAUCA', 'TAME', 'CRISTO REY', 'ARAUQUITA'),
      allowNull: true
    },
    novedad: {
      type: DataTypes.ENUM('NUEVO', 'CAMBIO', 'TRASLADO', 'ACTUALIZACION', 'TRASLADO_COMPETENCIA', 'TRASLADO_CANAL'),
      allowNull: true
    },
    vigenciaDesde: {
      type: DataTypes.DATEONLY,
      allowNull: true
    },
    vigenciaHasta: {
      type: DataTypes.DATEONLY,
      allowNull: true
    },

    // ── Identificación ─────────────────────────────────────────
    tipoDocumento: {
      type: DataTypes.ENUM('CC', 'TI', 'CE', 'PA', 'NIT', 'PPT'),
      allowNull: false
    },
    numeroDocumento: {
      type: DataTypes.STRING(20),
      allowNull: false
      // Sin unique: una misma persona puede tener varios contratos.
      // La búsqueda sigue rápida por el índice no-único definido más abajo.
    },
    primerApellido: {
      type: DataTypes.STRING(80),
      allowNull: false
    },
    segundoApellido: {
      type: DataTypes.STRING(80),
      allowNull: true
    },
    primerNombre: {
      type: DataTypes.STRING(80),
      allowNull: false
    },
    segundoNombre: {
      type: DataTypes.STRING(80),
      allowNull: true
    },
    fechaNacimiento: {
      type: DataTypes.DATEONLY,
      allowNull: false
    },
    edad: {
      type: DataTypes.TINYINT.UNSIGNED,
      allowNull: false
    },
    sexo: {
      type: DataTypes.ENUM('F', 'M', 'X'),
      allowNull: false
    },
    estadoCivil: {
      type: DataTypes.ENUM('SOLTERO', 'CASADO', 'UNION_LIBRE', 'DIVORCIADO', 'VIUDO', 'SEPARADO'),
      allowNull: false
    },

    // ── Contacto ───────────────────────────────────────────────
    celular: {
      type: DataTypes.STRING(15),
      allowNull: false
    },
    celularTieneWhatsapp: {
      type: DataTypes.TINYINT(1).UNSIGNED,
      allowNull: false,
      defaultValue: 0,
      comment: 'Indicador informativo: el celular principal tiene WhatsApp activo'
    },
    celular2: {
      type: DataTypes.STRING(15),
      allowNull: true
    },
    email: {
      type: DataTypes.STRING(120),
      allowNull: true,
      validate: {
        isEmail: true
      }
    },

    // ── Ubicación ──────────────────────────────────────────────
    departamento: {
      type: DataTypes.STRING(80),
      allowNull: true
    },
    ciudad: {
      type: DataTypes.STRING(80),
      allowNull: true
    },
    barrio: {
      type: DataTypes.STRING(120),
      allowNull: true
    },
    direccion: {
      type: DataTypes.STRING(200),
      allowNull: true
    },

    // ── Empresa ────────────────────────────────────────────────
    empresaId: {
      type: DataTypes.INTEGER.UNSIGNED,
      allowNull: true,
      references: {
        model: 'empresas',
        key: 'id'
      }
    },
    nit: {
      type: DataTypes.STRING(20),
      allowNull: true
    },
    nombreEmpresa: {
      type: DataTypes.STRING(200),
      allowNull: true
    },

    // ── Convenio empresarial ───────────────────────────────────
    // Discriminador real del formulario público por el que entró la afiliación.
    // `origen` solo distingue el canal (asesor / público); el convenio concreto
    // se identifica por esta FK, para no tener que hacer un ALTER del ENUM cada
    // vez que se da de alta una empresa.
    convenioId: {
      type: DataTypes.INTEGER.UNSIGNED,
      allowNull: true,
      references: {
        model: 'convenios',
        key: 'id'
      },
      comment: 'Convenio empresarial por el que se registró (null = asesor o Veolia)'
    },

    // ── Unidad de negocio Veolia ───────────────────────────────
    unidadNegocio: {
      type: DataTypes.STRING(300),
      allowNull: true
    },
    planVeolia: {
      type: DataTypes.ENUM('PLATINO', 'ORO'),
      allowNull: true
    },

    // ── Información comercial ──────────────────────────────────
    canal: {
      type: DataTypes.ENUM('EMPRESARIAL', 'INDIVIDUAL', 'CENS'),
      allowNull: true
    },
    producto: {
      type: DataTypes.ENUM('VERDE', 'INTEGRAL', 'CENS'),
      allowNull: true
    },
    grupo: {
      type: DataTypes.ENUM('UNIPERSONAL', 'UNIPERSONAL_II', 'UNIFAMILIAR', 'BASICO', 'CENS_II', 'INDIVIDUAL', 'TRADICIONAL', 'UNIFAMILIAR_INDIV_II', 'BASICO_INDIV_II'),
      allowNull: true
    },
    asistenciaFueraDeCasa: {
      type: DataTypes.ENUM('SI', 'NO'),
      allowNull: true
    },

    // ── Actividad económica ────────────────────────────────────
    actividadEconomica: {
      type: DataTypes.STRING(200),
      allowNull: true
    },
    ocupacion: {
      type: DataTypes.STRING(150),
      allowNull: true
    },
    codigoCiiu: {
      type: DataTypes.STRING(10),
      allowNull: true
    },
    origenRecursos: {
      type: DataTypes.STRING(100),
      allowNull: true,
      field: 'origen_recursos',
      comment: 'SARLAFT: origen de recursos (CSV: SALARIO,COMERCIO,RENTA,PENSION)'
    },
    esPep: {
      type: DataTypes.STRING(2),
      allowNull: false,
      defaultValue: 'NO',
      field: 'es_pep',
      comment: 'SARLAFT: persona expuesta políticamente (SI/NO)'
    },
    pepVinculoFamiliar: {
      type: DataTypes.STRING(2),
      allowNull: false,
      defaultValue: 'NO',
      field: 'pep_vinculo_familiar',
      comment: 'SARLAFT: vínculo familiar hasta 2do grado con PEP (SI/NO)'
    },
    pepNombre: {
      type: DataTypes.STRING(150), allowNull: true, field: 'pep_nombre',
      comment: 'SARLAFT: nombre del familiar PEP'
    },
    pepCargo: {
      type: DataTypes.STRING(150), allowNull: true, field: 'pep_cargo',
      comment: 'SARLAFT: cargo del familiar PEP'
    },
    pepEntidad: {
      type: DataTypes.STRING(150), allowNull: true, field: 'pep_entidad',
      comment: 'SARLAFT: entidad del familiar PEP'
    },

    // ── Campos exclusivos canal CENS ───────────────────────────
    usuarioCens: {
      type: DataTypes.STRING(80),
      allowNull: true
    },
    cicloEstrato: {
      type: DataTypes.STRING(20),
      allowNull: true
    },
    relacionPredio: {
      type: DataTypes.ENUM('FAMILIAR', 'ARRENDADO', 'PROPIETARIO'),
      allowNull: true
    },

    // ── Observaciones ──────────────────────────────────────────
    observaciones: {
      type: DataTypes.TEXT,
      allowNull: true
    },

    // ── Trazabilidad del registro ──────────────────────────────
    asesorId: {
      type: DataTypes.INTEGER.UNSIGNED,
      allowNull: true,
      comment: 'Usuario (asesor) que registró la afiliación'
    },
    origen: {
      type: DataTypes.ENUM('ASESOR', 'VEOLIA', 'CONVENIO', 'CONVENIO_PUBLICO'),
      allowNull: false,
      defaultValue: 'ASESOR',
      comment: 'ASESOR = registrado por asesor; VEOLIA, CONVENIO y CONVENIO_PUBLICO = registro público sin sesión. ' +
               'Un solo valor CONVENIO para todos los convenios: el cuál se identifica con convenioId. ' +
               'CONVENIO_PUBLICO = registro público del canal empresarial (subsistema C) por slug de empresa.'
    },

    // ── Primera cuota / soporte de pago ───────────────────────
    formaPago: {
      type: DataTypes.ENUM('EFECTIVO', 'TRANSFERENCIA', 'CORRESPONSAL', 'POSFECHADO', 'PAGO_EN_CAJA', 'EFECTY', 'SUPER_GIROS'),
      allowNull: true,
      comment: 'Forma de pago de la primera cuota'
    },
    soportePago: {
      type: DataTypes.STRING(500),
      allowNull: true,
      comment: 'Nombre del archivo soporte de pago primera cuota'
    },
    referenciaPago1: {
      type: DataTypes.STRING(200),
      allowNull: true,
      comment: 'Referencia de pago 1 (no. transacción, recibo, etc.)'
    },
    referenciaPago2: {
      type: DataTypes.STRING(200),
      allowNull: true,
      comment: 'Referencia de pago 2'
    },
    referenciaPago3: {
      type: DataTypes.STRING(200),
      allowNull: true,
      comment: 'Referencia de pago 3'
    },
    valorRecibido: {
      type: DataTypes.DECIMAL(12, 2),
      allowNull: true,
      comment: 'Valor efectivamente recibido en la primera cuota (puede diferir del valorCuota)'
    },
    fechaPagoTentativa: {
      type: DataTypes.DATEONLY,
      allowNull: true,
      comment: 'Fecha tentativa de pago para forma POSFECHADO'
    },
    fechaPago: {
      type: DataTypes.DATEONLY,
      allowNull: true,
      comment: 'Fecha en que se realizó el primer pago (la ingresa el asesor, por defecto el día del registro)'
    },
    contratoCompetencia: {
      type: DataTypes.STRING(500),
      allowNull: true,
      comment: 'Archivo contrato de la competencia (legacy, 1 solo archivo)'
    },
    contratosCompetencia: {
      type: DataTypes.JSON,
      allowNull: true,
      field: 'contratos_competencia',
      comment: 'Lista de archivos del contrato de la competencia (TRASLADO_COMPETENCIA, hasta 10)'
    },

    // ── Afiliado diferente al contratante + cédula ─────────────
    diferenteAlContratante: {
      type: DataTypes.TINYINT(1).UNSIGNED,
      allowNull: false,
      defaultValue: 0,
      comment: '1 = el afiliado es diferente al contratante'
    },
    cedulaFrontal: {
      type: DataTypes.STRING(500),
      allowNull: true,
      comment: 'Nombre del archivo foto cédula cara frontal'
    },
    cedulaReverso: {
      type: DataTypes.STRING(500),
      allowNull: true,
      comment: 'Nombre del archivo foto cédula cara reverso'
    },

    // ── Control de rechazo ─────────────────────────────────────
    rechazado: {
      type: DataTypes.TINYINT(1).UNSIGNED,
      allowNull: false,
      defaultValue: 0,
      comment: '1 = rechazado por el aprobador; 0 = sin rechazo'
    },
    rechazadoParcial: {
      type: DataTypes.TINYINT(1).UNSIGNED,
      allowNull: false,
      defaultValue: 0,
      comment: '1 = rechazado parcialmente (beneficiarios inactivados); pendiente corrección del asesor'
    },
    hashCorreccion: {
      type: DataTypes.STRING(64),
      allowNull: true,
      defaultValue: null,
      comment: 'Hash AES-256 del ID para la URL /corregir/:hash; se genera al hacer rechazo parcial'
    },
    motivoRechazo: {
      type: DataTypes.TEXT,
      allowNull: true,
      comment: 'Motivo de rechazo ingresado por el aprobador'
    },

    // ── Control de estado ──────────────────────────────────────
    notificacionRecibo: {
      type: DataTypes.INTEGER(1).UNSIGNED,
      allowNull: true,
      defaultValue: 0
    },
    fechaNotificacionRecibo: {
      type: DataTypes.DATE,
      allowNull: true
    },
    estadoRegistro: {
      type: DataTypes.INTEGER(1).UNSIGNED,
      allowNull: true,
      defaultValue: 0
    },
    numeroContrato: {
      type: DataTypes.STRING(50),
      allowNull: true,
      comment: 'Número de contrato asignado al aprobar la afiliación'
    },
    anulado: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
      comment: 'Afiliación anulada después de aprobada (1 = anulada)'
    },
    fechaAnulacion: {
      type: DataTypes.DATE,
      allowNull: true
    },
    motivoAnulacion: {
      type: DataTypes.TEXT,
      allowNull: true
    },
    anuladoPor: {
      type: DataTypes.INTEGER,
      allowNull: true,
      comment: 'Usuario que anuló la afiliación'
    },
    esRetoma: {
      type: DataTypes.TINYINT,
      allowNull: false,
      defaultValue: 0,
      field: 'es_retoma',
      comment: 'Retoma de una anulada: al re-aprobar NO genera carné/certificado/recibo'
    },
    desistido: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
      comment: 'Afiliación desistida por el cliente antes de aprobar (1 = desistida)'
    },
    fechaDesistimiento: {
      type: DataTypes.DATE,
      allowNull: true
    },
    motivoDesistimiento: {
      type: DataTypes.TEXT,
      allowNull: true
    },
    desistidoPor: {
      type: DataTypes.INTEGER,
      allowNull: true,
      comment: 'Usuario que registró el desistimiento'
    },
    notificacionAprobacion: {
      type: DataTypes.INTEGER(1).UNSIGNED,
      allowNull: true,
      defaultValue: 0
    },
    fechaNotificacionAprobacion: {
      type: DataTypes.DATE,
      allowNull: true
    },

    // ── Firma electrónica Adobe Sign ──────────────────────────
    // n8n inicia la solicitud (notificarFirma) y al firmar el cliente
    // hace callback al backend que pobla estos campos.
    urlFirmaAdobe: {
      type: DataTypes.STRING(500),
      allowNull: true,
      comment: 'URL del documento firmado en Adobe Sign'
    },
    fechaFirmaAdobe: {
      type: DataTypes.DATEONLY,
      allowNull: true,
      comment: 'Fecha en la que el cliente firmó (NULL = pendiente)'
    },
    transaccionFirmaAdobe: {
      type: DataTypes.STRING(100),
      allowNull: true,
      comment: 'ID de transacción de Adobe Sign'
    },
    fechaActualizacionFirma: {
      type: DataTypes.DATE,
      allowNull: true,
      comment: 'Última actualización del estado de la firma'
    },
    urlCertificadoAfiliacion: {
      type: DataTypes.STRING(500),
      allowNull: true,
      comment: 'URL del certificado de afiliación generado tras aprobación'
    },

    // ── Legalización (gestión de comisiones) ──────────────────
    legalizado: {
      type: DataTypes.TINYINT.UNSIGNED,
      allowNull: false,
      defaultValue: 0,
      comment: '1 = legalizado ante el sistema regional'
    },
    numeroPlanilla: {
      type: DataTypes.STRING(50),
      allowNull: true,
      field: 'numero_planilla',
      comment: 'Número de planilla asignado por el asesor al legalizar'
    },
    fechaLegalizacion: {
      type: DataTypes.DATE,
      allowNull: true,
      field: 'fecha_legalizacion'
    },
    legalizacionAsesorId: {
      type: DataTypes.INTEGER,           // signed: usuarios.id es INT signed
      allowNull: true,
      field: 'legalizacion_asesor_id'
    },
    liquidado: {
      type: DataTypes.TINYINT.UNSIGNED,
      allowNull: false,
      defaultValue: 0,
      comment: '1 = liquidado (incluido en una liquidación de comisiones). Una sola vez.'
    },
    fechaLiquidacion: {
      type: DataTypes.DATE,
      allowNull: true,
      field: 'fecha_liquidacion'
    },
    liquidacionAsesorId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      field: 'liquidacion_asesor_id'
    }
  }, {
    tableName: 'afiliados',
    timestamps: true,
    indexes: [
      // Índice NO único: una persona puede registrar varios contratos.
      // El antiguo UNIQUE INDEX uq_documento debe eliminarse manualmente
      // en producción (ver scripts/drop_unique_numerodocumento.sql).
      {
        fields: ['numeroDocumento']
      },
      {
        fields: ['empresaId']
      },
      {
        fields: ['estadoRegistro']
      }
    ]
  });

  Afiliado.associate = function(models) {
    // Un afiliado tiene muchos beneficiarios
    Afiliado.hasMany(models.Beneficiario, {
      as: 'beneficiarios',
      foreignKey: 'afiliadoId',
      onDelete: 'CASCADE'
    });

    // Un afiliado pertenece a una empresa (opcional)
    Afiliado.belongsTo(models.Empresa, {
      as: 'empresa',
      foreignKey: 'empresaId'
    });

    // Un afiliado puede provenir de un convenio empresarial (opcional)
    Afiliado.belongsTo(models.Convenio, {
      as: 'convenio',
      foreignKey: 'convenioId'
    });

    // Un afiliado puede tener muchos seguros
    Afiliado.hasMany(models.Seguro, {
      as: 'seguros',
      foreignKey: 'afiliadoId',
      onDelete: 'CASCADE'
    });

    // Un afiliado tiene un contrato (relación 1:1)
    Afiliado.hasOne(models.ContratoValor, {
      as: 'contrato',
      foreignKey: 'afiliadoId',
      onDelete: 'CASCADE'
    });

    // Un afiliado fue registrado por un asesor (usuario)
    Afiliado.belongsTo(models.Usuario, {
      as: 'asesor',
      foreignKey: 'asesorId'
    });

    // Trazabilidad de acciones sobre el afiliado
    Afiliado.hasMany(models.Trazabilidad, {
      as: 'trazabilidad',
      foreignKey: 'afiliadoId'
    });

    // Recibo de caja (1:1) — un afiliado tiene a lo sumo un recibo emitido
    Afiliado.hasOne(models.ReciboCaja, {
      as: 'recibo',
      foreignKey: 'afiliadoId'
    });

    // Usuario que realizó la legalización
    Afiliado.belongsTo(models.Usuario, {
      as: 'legalizador',
      foreignKey: 'legalizacionAsesorId'
    });
  };

  return Afiliado;
};