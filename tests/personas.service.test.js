/**
 * personas.service: consultas de alcance y de la lista cross-área. Modelos
 * simulados con jest.mock: nunca toca la base.
 */
jest.mock('../src/sv/models', () => ({
  sequelize:   { transaction: jest.fn() },
  SvPersona:   { findByPk: jest.fn(), findOne: jest.fn(), create: jest.fn() },
  SvProspecto: { findAll: jest.fn() },
  SvGestion:   { findAll: jest.fn() },
  SvCambioDato: { bulkCreate: jest.fn() },
  SvArea: {}, SvGrupo: {}, SvEstado: {}, SvUsuario: {},
  SvResultado: {}, SvEmpresa: {}
}));

const { Op } = require('sequelize');
const { sequelize, SvPersona, SvProspecto, SvCambioDato } = require('../src/sv/models');
const personas = require('../src/sv/services/personas.service');

beforeEach(() => {
  jest.clearAllMocks();
  SvProspecto.findAll.mockResolvedValue([]);
});

describe('alcancesDePersona', () => {
  test('titular o contacto, activos e inactivos, solo los 4 campos del alcance', async () => {
    const filas = [{ prosp_id: 1, prosp_asesor_id: 10, prosp_grupo_id: 1, prosp_area_id: 1 }];
    SvProspecto.findAll.mockResolvedValue(filas);

    await expect(personas.alcancesDePersona(7)).resolves.toBe(filas);

    expect(SvProspecto.findAll).toHaveBeenCalledTimes(1);
    const opts = SvProspecto.findAll.mock.calls[0][0];
    expect(opts.where[Op.or]).toEqual([{ prosp_persona_id: 7 }, { prosp_contacto_empresa_id: 7 }]);
    expect(opts.where).not.toHaveProperty('prosp_activo');
    expect(opts.attributes).toEqual(['prosp_id', 'prosp_asesor_id', 'prosp_grupo_id', 'prosp_area_id']);
    expect(opts.include).toBeUndefined();
  });
});

describe('prospectosActivos: solo los campos que pinta el aviso cross-área', () => {
  test('mismo filtro y orden, atributos del prospecto recortados', async () => {
    await personas.prospectosActivos(7);

    const opts = SvProspecto.findAll.mock.calls[0][0];
    expect(opts.where.prosp_activo).toBe(1);
    expect(opts.where[Op.or]).toEqual([{ prosp_persona_id: 7 }, { prosp_contacto_empresa_id: 7 }]);
    expect(opts.order).toEqual([['prosp_updated_at', 'DESC']]);
    expect(opts.attributes).toEqual([
      'prosp_id', 'prosp_area_id', 'prosp_grupo_id', 'prosp_estado_id',
      'prosp_asesor_id', 'prosp_empresa_id', 'prosp_subproceso',
      'prosp_prox_gestion_fecha', 'prosp_prox_gestion_hora', 'prosp_updated_at'
    ]);
  });

  test('asesor sin correo, empresa sin NIT y sin fuente', async () => {
    await personas.prospectosActivos(7);

    const { include } = SvProspecto.findAll.mock.calls[0][0];
    const porAlias = Object.fromEntries(include.map(i => [i.as, i]));
    expect(Object.keys(porAlias).sort()).toEqual(['area', 'asesor', 'empresa', 'estado', 'grupo']);
    expect(porAlias.asesor.attributes).toEqual(['usr_id', 'usr_nombre', 'usr_apellido']);
    expect(porAlias.empresa.attributes).toEqual(['empresa_id', 'empresa_razon_social']);
    expect(porAlias.area.attributes).toEqual(['area_id', 'area_codigo', 'area_nombre', 'area_color_hex', 'area_icono']);
    expect(porAlias.grupo.attributes).toEqual(['grupo_id', 'grupo_codigo', 'grupo_nombre']);
    expect(porAlias.estado.attributes).toEqual([
      'estado_id', 'estado_codigo', 'estado_nombre', 'estado_color_hex', 'estado_es_final', 'estado_es_ganado'
    ]);
  });
});

describe('actualizar', () => {
  const t = { commit: jest.fn(), rollback: jest.fn() };

  // Persona guardada: principal 3001112233, sin alterno.
  function guardada(extra = {}) {
    const p = {
      persona_id: 1, persona_nombre: 'ANA RUIZ', persona_apellido: null,
      persona_telefono_principal: '3001112233', persona_telefono_norm: '3001112233', persona_telefono_alterno: null,
      persona_email: null, persona_documento_tipo: null, persona_documento_num: null,
      persona_direccion: null, persona_barrio: null, persona_ciudad: 'Cucuta',
      persona_fecha_nacimiento: null, persona_genero: null, ...extra
    };
    p.update = jest.fn(async (d) => Object.assign(p, d));
    return p;
  }

  let p;
  beforeEach(() => {
    jest.resetAllMocks();
    sequelize.transaction.mockResolvedValue(t);
    p = guardada();
    SvPersona.findByPk.mockResolvedValue(p);
    SvPersona.findOne.mockResolvedValue(null);
    SvProspecto.findAll.mockResolvedValue([]);
  });

  const datosGuardados = () => p.update.mock.calls[0][0];

  test('lee la persona con bloqueo dentro de la transacción y devuelve la persona', async () => {
    const r = await personas.actualizar(1, { persona_barrio: 'Centro' }, 10);
    expect(SvPersona.findByPk).toHaveBeenCalledWith(1, { transaction: t, lock: true });
    expect(p.update).toHaveBeenCalledWith({ persona_barrio: 'Centro' }, { transaction: t });
    expect(t.commit).toHaveBeenCalledTimes(1);
    expect(r).toBe(p);
  });

  test('solo guarda los campos de la persona', async () => {
    await personas.actualizar(1, { persona_barrio: 'Centro', persona_id: 99, persona_telefono_norm: 'x' }, 10);
    expect(datosGuardados()).toEqual({ persona_barrio: 'Centro' });
  });

  test('cambia el principal: el anterior pasa al alterno vacío', async () => {
    await personas.actualizar(1, { persona_telefono_principal: '3004445566' }, 10);
    expect(datosGuardados()).toEqual({
      persona_telefono_principal: '3004445566',
      persona_telefono_norm: '3004445566',
      persona_telefono_alterno: '3001112233'
    });
  });

  test('intercambio: el nuevo principal era el alterno, que recibe el anterior', async () => {
    p = guardada({ persona_telefono_alterno: '3004445566' });
    SvPersona.findByPk.mockResolvedValue(p);
    await personas.actualizar(1, { persona_telefono_principal: '300 444 5566' }, 10);
    expect(datosGuardados()).toEqual({
      persona_telefono_principal: '300 444 5566',
      persona_telefono_norm: '3004445566',
      persona_telefono_alterno: '3001112233'
    });
  });

  test('un alterno con otro número no se toca', async () => {
    p = guardada({ persona_telefono_alterno: '3107778899' });
    SvPersona.findByPk.mockResolvedValue(p);
    await personas.actualizar(1, { persona_telefono_principal: '3004445566' }, 10);
    expect(datosGuardados()).not.toHaveProperty('persona_telefono_alterno');
  });

  test('el alterno que llega vacío en el cuerpo recibe el anterior', async () => {
    p = guardada({ persona_telefono_alterno: '3107778899' });
    SvPersona.findByPk.mockResolvedValue(p);
    await personas.actualizar(1, { persona_telefono_principal: '3004445566', persona_telefono_alterno: '' }, 10);
    expect(datosGuardados().persona_telefono_alterno).toBe('3001112233');
  });

  test('un cambio solo de formato no mueve el alterno ni busca duplicados', async () => {
    await personas.actualizar(1, { persona_telefono_principal: '300 111 2233' }, 10);
    expect(datosGuardados()).toEqual({ persona_telefono_principal: '300 111 2233' });
    expect(SvPersona.findOne).not.toHaveBeenCalled();
  });

  test('número de otra persona → DUPLICATE_PHONE, sin guardar y revertido', async () => {
    SvPersona.findOne.mockResolvedValue({ persona_id: 2, persona_nombre: 'JORGE' });
    SvProspecto.findAll.mockResolvedValue([{ prosp_id: 7 }]);
    const e = await personas.actualizar(1, { persona_telefono_principal: '3004445566' }, 10).catch((x) => x);
    expect(e.code).toBe('DUPLICATE_PHONE');
    expect(e.persona).toEqual({ persona_id: 2, persona_nombre: 'JORGE' });
    expect(e.prospectos_activos).toEqual([{ prosp_id: 7 }]);
    expect(SvPersona.findOne.mock.calls[0][0]).toEqual({ where: { persona_telefono_norm: '3004445566' }, transaction: t });
    expect(p.update).not.toHaveBeenCalled();
    expect(t.rollback).toHaveBeenCalledTimes(1);
    expect(t.commit).not.toHaveBeenCalled();
  });

  test('teléfono inválido → VALIDATION_ERROR', async () => {
    const e = await personas.actualizar(1, { persona_telefono_principal: '12-34' }, 10).catch((x) => x);
    expect(e.code).toBe('VALIDATION_ERROR');
    expect(t.rollback).toHaveBeenCalledTimes(1);
  });

  test('nacimiento y género vacíos se guardan como null', async () => {
    p = guardada({ persona_fecha_nacimiento: '1958-03-14', persona_genero: 'F' });
    SvPersona.findByPk.mockResolvedValue(p);
    await personas.actualizar(1, { persona_fecha_nacimiento: '', persona_genero: '' }, 10);
    expect(datosGuardados()).toEqual({ persona_fecha_nacimiento: null, persona_genero: null });
  });

  test('registra una fila por campo cambiado, con el usuario, en la transacción', async () => {
    await personas.actualizar(1, { persona_nombre: 'ANA MARIA RUIZ', persona_telefono_principal: '3004445566' }, 10);
    expect(SvCambioDato.bulkCreate).toHaveBeenCalledWith([
      { cd_entidad: 'persona', cd_entidad_id: 1, cd_campo: 'persona_nombre', cd_antes: 'ANA RUIZ', cd_despues: 'ANA MARIA RUIZ', cd_usr_id: 10 },
      { cd_entidad: 'persona', cd_entidad_id: 1, cd_campo: 'persona_telefono_principal', cd_antes: '3001112233', cd_despues: '3004445566', cd_usr_id: 10 },
      { cd_entidad: 'persona', cd_entidad_id: 1, cd_campo: 'persona_telefono_alterno', cd_antes: null, cd_despues: '3001112233', cd_usr_id: 10 }
    ], { transaction: t });
  });

  describe('fecha de nacimiento leída como Date', () => {
    beforeEach(() => {
      p = guardada({ persona_fecha_nacimiento: new Date('1958-03-14T05:00:00Z') });
      SvPersona.findByPk.mockResolvedValue(p);
    });

    test('reenviar el mismo día no registra cambio', async () => {
      await personas.actualizar(1, { persona_fecha_nacimiento: '1958-03-14' }, 10);
      expect(SvCambioDato.bulkCreate).not.toHaveBeenCalled();
    });

    test('un día distinto se registra como YYYY-MM-DD', async () => {
      await personas.actualizar(1, { persona_fecha_nacimiento: '1960-01-01' }, 10);
      expect(SvCambioDato.bulkCreate).toHaveBeenCalledWith([
        { cd_entidad: 'persona', cd_entidad_id: 1, cd_campo: 'persona_fecha_nacimiento', cd_antes: '1958-03-14', cd_despues: '1960-01-01', cd_usr_id: 10 }
      ], { transaction: t });
    });

    test('vaciar la fecha deja el día anterior y null', async () => {
      await personas.actualizar(1, { persona_fecha_nacimiento: '' }, 10);
      expect(SvCambioDato.bulkCreate).toHaveBeenCalledWith([
        { cd_entidad: 'persona', cd_entidad_id: 1, cd_campo: 'persona_fecha_nacimiento', cd_antes: '1958-03-14', cd_despues: null, cd_usr_id: 10 }
      ], { transaction: t });
    });
  });

  test('sin cambios reales no escribe registro y confirma', async () => {
    await personas.actualizar(1, { persona_nombre: 'ANA RUIZ', persona_barrio: '' }, 10);
    expect(SvCambioDato.bulkCreate).not.toHaveBeenCalled();
    expect(t.commit).toHaveBeenCalledTimes(1);
  });

  test('si falla el registro, el cambio se revierte', async () => {
    SvCambioDato.bulkCreate.mockRejectedValue(new Error('db caída'));
    await expect(personas.actualizar(1, { persona_nombre: 'OTRA' }, 10)).rejects.toThrow('db caída');
    expect(t.rollback).toHaveBeenCalledTimes(1);
    expect(t.commit).not.toHaveBeenCalled();
  });

  test('persona inexistente → NOT_FOUND y revertido', async () => {
    SvPersona.findByPk.mockResolvedValue(null);
    const e = await personas.actualizar(999, { persona_nombre: 'X' }, 10).catch((x) => x);
    expect(e.code).toBe('NOT_FOUND');
    expect(t.rollback).toHaveBeenCalledTimes(1);
  });
});
