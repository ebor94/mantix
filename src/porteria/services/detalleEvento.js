// src/porteria/services/detalleEvento.js
// Validación de la entrada de un registro y resolución de su detalle (motivo, referencia y conductor),
// compartida por registrar y corregir. Todo dato de H360 y del AD se valida aquí, en el backend.
const PorteriaError = require('../utils/PorteriaError');
const { normalizarPlaca } = require('../utils/placa');
const { aplica } = require('../repositorios/motivos');

const SENTIDOS = ['INGRESO', 'SALIDA'];
const TIPOS = ['PROPIO', 'PROVEEDOR_ASISTENCIA', 'PROVEEDOR'];
const CAMPOS_REFERENCIA = ['motivo_id', 'asistencia_id', 'asistencia_ids', 'exequia_id', 'referencia_texto', 'destino_sede_id', 'destino_texto', 'opcion'];
const CAMPOS_CONDUCTOR = ['conductor_usuario', 'conductor_nombre', 'conductor_documento', 'conductor_otro', 'empresa', 'conductores_adicionales'];
const MAX_ASISTENCIAS = 10;
const MAX_CONDUCTORES = 4; // el principal y hasta 3 adicionales
const CAMPOS_CORREGIBLES = [...CAMPOS_REFERENCIA, ...CAMPOS_CONDUCTOR, 'kilometraje', 'observaciones'];

const formato = (message) => new PorteriaError(400, 'VALIDACION', message);
const regla = (message) => new PorteriaError(422, 'VALIDACION', message);

/** Texto opcional: recortado; vacío → null; si no es texto o pasa de `max` → 400. */
function texto(valor, max, campo) {
  if (valor === undefined || valor === null) return null;
  if (typeof valor !== 'string') throw formato(`Valor inválido en ${campo}`);
  const recortado = valor.trim();
  if (recortado.length > max) throw formato(`Texto demasiado largo en ${campo}`);
  return recortado === '' ? null : recortado;
}

/** Entero opcional en [min, max]; acepta 12 o '12'. Vacío o solo espacios → null; otro tipo → 400. */
function entero(valor, campo, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (valor === undefined || valor === null) return null;
  if (typeof valor === 'string') {
    const recortado = valor.trim();
    if (recortado === '') return null;
    valor = recortado;
  } else if (typeof valor !== 'number') {
    throw formato(`Valor inválido en ${campo}`);
  }
  const n = Number(valor);
  if (!Number.isInteger(n) || n < min || n > max) throw formato(`Valor inválido en ${campo}`);
  return n;
}

/** Ids de asistencias (los motivos de asistencia admiten varias en un mismo vehículo). Vacía → null. */
function listaAsistencias(valor) {
  if (valor === undefined || valor === null) return null;
  if (!Array.isArray(valor)) throw formato('Valor inválido en asistencias');
  const ids = valor.map((v) => entero(v, 'asistencias'));
  if (ids.some((id) => id === null)) throw formato('Valor inválido en asistencias');
  if (ids.length === 0) return null;
  if (ids.length > MAX_ASISTENCIAS) throw formato(`Máximo ${MAX_ASISTENCIAS} asistencias`);
  if (new Set(ids).size !== ids.length) throw formato('Las asistencias se repiten');
  return ids;
}

/** Conductores que van con el principal en el mismo vehículo. */
function listaConductores(valor) {
  if (valor === undefined || valor === null) return [];
  if (!Array.isArray(valor) || valor.some((c) => !c || typeof c !== 'object' || Array.isArray(c))) throw formato('Valor inválido en conductores');
  if (valor.length > MAX_CONDUCTORES - 1) throw formato(`Máximo ${MAX_CONDUCTORES} conductores`);
  return valor.map((c) => ({
    conductor_usuario: texto(c.conductor_usuario, 100, 'conductor'),
    conductor_nombre: texto(c.conductor_nombre, 150, 'nombre del conductor'),
    conductor_documento: texto(c.conductor_documento, 30, 'documento del conductor'),
    conductor_otro: booleano(c.conductor_otro),
  }));
}

const booleano = (v) => v === true || v === 'true' || v === 1 || v === '1';

function leerDetalle(body) {
  return {
    motivo_id: entero(body.motivo_id, 'motivo'),
    asistencia_id: entero(body.asistencia_id, 'asistencia'),
    asistencia_ids: listaAsistencias(body.asistencia_ids),
    exequia_id: entero(body.exequia_id, 'exequia'),
    referencia_texto: texto(body.referencia_texto, 255, 'referencia'),
    destino_sede_id: entero(body.destino_sede_id, 'sede de destino'),
    destino_texto: texto(body.destino_texto, 150, 'destino'),
    opcion: texto(body.opcion, 60, 'opción'),
    conductor_usuario: texto(body.conductor_usuario, 100, 'conductor'),
    conductor_nombre: texto(body.conductor_nombre, 150, 'nombre del conductor'),
    conductor_documento: texto(body.conductor_documento, 30, 'documento del conductor'),
    conductor_otro: booleano(body.conductor_otro),
    empresa: texto(body.empresa, 150, 'empresa'),
    conductores_adicionales: listaConductores(body.conductores_adicionales),
    kilometraje: entero(body.kilometraje, 'kilometraje', { min: 0, max: 5000000 }),
    observaciones: texto(body.observaciones, 500, 'observaciones'),
  };
}

const esObjeto = (body) => body !== null && typeof body === 'object' && !Array.isArray(body);

const CLAVE_CLIENTE = /^[A-Za-z0-9-]{8,64}$/;

/** Clave que el front genera por registro para que un reintento no duplique el evento. */
function claveCliente(valor) {
  if (valor === undefined || valor === null || valor === '') return null;
  if (typeof valor !== 'string' || !CLAVE_CLIENTE.test(valor)) throw formato('Clave de registro inválida');
  return valor;
}

function leerEntradaRegistro(body) {
  if (!esObjeto(body)) throw formato('Datos inválidos');
  if (!SENTIDOS.includes(body.sentido)) throw formato('Indica si es ingreso o salida');
  const placa = typeof body.placa === 'string' ? normalizarPlaca(body.placa) : '';
  if (!placa) throw formato('Indica la placa');
  if (placa.length > 20) throw formato('La placa es demasiado larga');
  const tipo = body.tipo_vehiculo === undefined || body.tipo_vehiculo === null || body.tipo_vehiculo === '' ? null : body.tipo_vehiculo;
  if (tipo !== null && !TIPOS.includes(tipo)) throw formato('Tipo de vehículo inválido');
  const detalle = leerDetalle(body);
  if (!detalle.motivo_id) throw formato('Indica el motivo');
  return {
    sentido: body.sentido, placa, tipo_vehiculo: tipo, ...detalle,
    forzar: booleano(body.forzar), guardar_en_catalogo: booleano(body.guardar_en_catalogo),
    clave_cliente: claveCliente(body.clave_cliente),
  };
}

function leerCambiosCorreccion(body) {
  if (!esObjeto(body)) throw formato('Datos inválidos');
  if (['placa', 'sentido', 'tipo_vehiculo', 'sede_id'].some((c) => c in body)) {
    throw formato('La placa, el sentido, el tipo y la sede no se corrigen: anula el registro y regístralo de nuevo');
  }
  const leido = leerDetalle(body);
  const cambios = Object.fromEntries(CAMPOS_CORREGIBLES.filter((c) => c in body).map((c) => [c, leido[c]]));
  if (Object.keys(cambios).length === 0) throw formato('No hay cambios');
  if ('motivo_id' in cambios && !cambios.motivo_id) throw formato('Indica el motivo');
  return cambios;
}

function crearResolutorDetalle({ h360, conductores, motivos }) {
  const SIN_REFERENCIA = { asistencia_id: null, exequia_id: null, referencia_texto: null, referencia_snapshot: null };

  const fotoAsistencia = (a) => ({ codigo: a.codigo, nombre_ser_querido: a.nombre_ser_querido, contrato: a.contrato });

  async function resolverReferencia(motivo, entrada) {
    // asistencia_ids (varias) tiene prioridad sobre asistencia_id; los motivos de asistencia y de traslado admiten varias.
    const ids = entrada.asistencia_ids && entrada.asistencia_ids.length ? entrada.asistencia_ids : entrada.asistencia_id ? [entrada.asistencia_id] : [];
    const datos = { ...entrada, asistencia_id: ids[0] ?? null };
    switch (motivo.tipo_referencia) {
      case 'ASISTENCIA': {
        if (ids.length === 0) {
          if (motivo.referencia_obligatoria) throw regla('Selecciona la asistencia');
          return SIN_REFERENCIA;
        }
        const asistencias = [];
        for (const id of ids) {
          const a = await h360.obtenerAsistenciaVigente(id);
          if (!a) throw regla('La asistencia no existe o ya no está activa');
          asistencias.push(a);
        }
        const [primera] = asistencias;
        return {
          ...SIN_REFERENCIA,
          asistencia_id: primera.id,
          referencia_snapshot: {
            tipo: 'ASISTENCIA', ...fotoAsistencia(primera),
            ...(asistencias.length > 1 ? { asistencias: asistencias.map((a) => ({ id: a.id, ...fotoAsistencia(a) })) } : {}),
          },
        };
      }
      case 'EXEQUIA': {
        if (!datos.exequia_id) {
          if (motivo.referencia_obligatoria) throw regla('Selecciona la exequia');
          return SIN_REFERENCIA;
        }
        const e = await h360.obtenerExequiaVigente(datos.exequia_id);
        if (!e) throw regla('La exequia no existe o ya terminó');
        return {
          ...SIN_REFERENCIA,
          exequia_id: e.id,
          referencia_snapshot: {
            tipo: 'EXEQUIA', codigo: e.asistencia_codigo, nombre_ser_querido: e.nombre_ser_querido,
            fecha: e.fecha, hora: e.hora, tipo_exequia: e.tipo,
          },
        };
      }
      case 'TRASLADO': {
        if (!datos.asistencia_id) {
          if (motivo.referencia_obligatoria) throw regla('Selecciona la asistencia');
          return SIN_REFERENCIA;
        }
        const asistencias = [];
        for (const id of ids) {
          const a = await h360.obtenerAsistenciaEnTraslado(id);
          if (!a) throw regla('La asistencia no está en encofrado, encuentro ni velación');
          asistencias.push(a);
        }
        const [primera] = asistencias;
        // Un solo destino para todos los Seres Queridos del vehículo.
        return {
          ...SIN_REFERENCIA,
          asistencia_id: primera.id,
          referencia_snapshot: {
            tipo: 'TRASLADO', ...fotoAsistencia(primera), ...await resolverDestino(datos),
            ...(asistencias.length > 1 ? { asistencias: asistencias.map((a) => ({ id: a.id, ...fotoAsistencia(a) })) } : {}),
          },
        };
      }
      case 'TEXTO':
        if (!datos.referencia_texto && motivo.referencia_obligatoria) throw regla('Escribe la referencia');
        return { ...SIN_REFERENCIA, referencia_texto: datos.referencia_texto };
      default:
        return SIN_REFERENCIA;
    }
  }

  /** La opción del motivo (p. ej. cremación o incineración colectiva): obligatoria si el motivo tiene opciones. */
  function resolverOpcion(motivo, datos) {
    if (!motivo.opciones || motivo.opciones.length === 0) return null;
    if (!datos.opcion) throw regla('Elige una opción');
    if (!motivo.opciones.includes(datos.opcion)) throw regla('La opción no es válida');
    return datos.opcion;
  }

  /** Destino del traslado: una sede activa o, si no es ninguna, el texto que escribió el guarda. */
  async function resolverDestino(datos) {
    if (datos.destino_sede_id) {
      const sede = await h360.obtenerSede(datos.destino_sede_id);
      if (!sede) throw regla('La sede de destino no existe');
      return { destino_sede_id: sede.id, destino: sede.nombre };
    }
    if (!datos.destino_texto) throw regla('Elige el destino');
    return { destino_sede_id: null, destino: datos.destino_texto };
  }

  async function resolverConductor(tipo, datos) {
    if (tipo !== 'PROPIO') {
      if (!datos.empresa || !datos.conductor_nombre || !datos.conductor_documento) {
        throw regla('Escribe la empresa, el nombre y el documento del conductor');
      }
      return {
        conductor_usuario: null, conductor_nombre: datos.conductor_nombre, conductor_documento: datos.conductor_documento,
        conductor_otro: false, empresa: datos.empresa,
      };
    }
    if (datos.conductor_otro) {
      if (!datos.conductor_nombre) throw regla('Escribe el nombre del conductor');
      return {
        conductor_usuario: null, conductor_nombre: datos.conductor_nombre, conductor_documento: datos.conductor_documento,
        conductor_otro: true, empresa: null,
      };
    }
    if (!datos.conductor_usuario) throw regla('Selecciona el conductor');
    const { conductor, listaCompleta } = await conductores.buscar(datos.conductor_usuario);
    if (conductor) {
      return { conductor_usuario: conductor.usuario, conductor_nombre: conductor.nombre, conductor_documento: null, conductor_otro: false, empresa: null };
    }
    // Con el AD sin responder del todo no se bloquea la portería: se acepta el usuario con el nombre del front.
    if (!listaCompleta && !datos.conductor_nombre) throw regla('No se pudo verificar el conductor. Escribe su nombre o elige "otro".');
    if (listaCompleta) throw regla('El conductor no está en la lista. Elige "otro" y escribe el nombre.');
    return { conductor_usuario: datos.conductor_usuario, conductor_nombre: datos.conductor_nombre, conductor_documento: null, conductor_otro: false, empresa: null };
  }

  const claveConductor = (c) => (c.conductor_usuario ? `u:${c.conductor_usuario}`
    : c.conductor_documento ? `d:${c.conductor_documento}` : `n:${String(c.conductor_nombre).toLocaleLowerCase('es')}`);

  /** Los que van con el principal: cada uno se valida como él; ninguno se repite. Sin adicionales → null. */
  async function resolverAdicionales(tipo, principal, adicionales) {
    if (!adicionales || adicionales.length === 0) return null;
    const vistos = new Set([claveConductor(principal)]);
    const resueltos = [];
    for (const c of adicionales) {
      const r = await resolverConductor(tipo, { ...c, empresa: principal.empresa });
      const clave = claveConductor(r);
      if (vistos.has(clave)) throw regla('Un conductor está repetido');
      vistos.add(clave);
      resueltos.push({ conductor_usuario: r.conductor_usuario, conductor_nombre: r.conductor_nombre, conductor_documento: r.conductor_documento, conductor_otro: r.conductor_otro });
    }
    return resueltos;
  }

  const copiar = (datos, campos) => Object.fromEntries(campos.map((c) => [c, datos[c] ?? null]));

  /**
   * Columnas de detalle de un evento. En una corrección, `conservar` copia lo que no cambió sin volver a
   * consultar H360 ni el AD (una asistencia ya cerrada no impide corregir el kilometraje).
   */
  async function resolver({ tipo, sentido, datos, conservar = {} }) {
    const motivo = await motivos.obtener(datos.motivo_id);
    if (!motivo) throw regla('El motivo no aplica a este vehículo o sentido');
    if (!conservar.referencia && (!motivo.activo || !aplica(motivo, tipo, sentido))) {
      throw regla('El motivo no aplica a este vehículo o sentido');
    }
    const referencia = conservar.referencia
      ? copiar(datos, ['asistencia_id', 'exequia_id', 'referencia_texto', 'referencia_snapshot', 'opcion'])
      : { ...await resolverReferencia(motivo, datos), opcion: resolverOpcion(motivo, datos) };
    let conductor;
    if (conservar.conductor) {
      conductor = { ...copiar(datos, CAMPOS_CONDUCTOR), conductor_otro: Boolean(datos.conductor_otro) };
    } else {
      const principal = await resolverConductor(tipo, datos);
      conductor = { ...principal, conductores_adicionales: await resolverAdicionales(tipo, principal, datos.conductores_adicionales) };
    }
    return {
      motivo: { id: motivo.id, codigo: motivo.codigo, nombre: motivo.nombre },
      columnas: {
        motivo_id: motivo.id,
        ...referencia,
        ...conductor,
        kilometraje: tipo === 'PROPIO' ? datos.kilometraje ?? null : null,
        observaciones: datos.observaciones ?? null,
      },
    };
  }

  return { resolver };
}

/**
 * Varios Seres Queridos en un vehículo se guardan como una fila por cada uno: cada fila lleva su asistencia y
 * un snapshot con solo ella. Sin lista devuelve las columnas tal cual.
 */
function porSerQuerido(columnas) {
  const lista = columnas.referencia_snapshot && columnas.referencia_snapshot.asistencias;
  if (!Array.isArray(lista) || lista.length < 2) return [columnas];
  // Cada fila conserva lo demás del snapshot (el tipo y, en un traslado, el destino) con los datos de su Ser Querido.
  const { asistencias, ...comun } = columnas.referencia_snapshot;
  return lista.map(({ id, ...foto }) => ({ ...columnas, asistencia_id: id, referencia_snapshot: { ...comun, ...foto } }));
}

/** Lo que comparten las filas de un mismo vehículo con varios Seres Queridos: al corregir una, cambia en todas. */
const CAMPOS_DEL_GRUPO = [...CAMPOS_CONDUCTOR, 'opcion', 'kilometraje', 'observaciones'];

module.exports = {
  porSerQuerido, CAMPOS_DEL_GRUPO,
  leerEntradaRegistro, leerCambiosCorreccion, crearResolutorDetalle, CAMPOS_REFERENCIA, CAMPOS_CONDUCTOR, TIPOS, SENTIDOS,
};
