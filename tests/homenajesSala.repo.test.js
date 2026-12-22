jest.mock('../src/sv/models', () => ({ sequelize: { query: jest.fn() } }));

const { sequelize } = require('../src/sv/models');
const repo = require('../src/sv/services/homenajesSala.repo');

beforeEach(() => jest.clearAllMocks());

describe('homenajesSala.repo', () => {
  test('listarEnCurso excluye FINALIZADO y ordena del más reciente', async () => {
    sequelize.query.mockResolvedValue([{ id: 1 }]);
    const filas = await repo.listarEnCurso();
    expect(filas).toEqual([{ id: 1 }]);
    const [sql, opts] = sequelize.query.mock.calls[0];
    expect(sql).toMatch(/FROM homenajes_sala h/);
    expect(sql).toMatch(/h\.estado <> :fin/);
    expect(sql).toMatch(/ORDER BY h\.created_at DESC/);
    expect(opts.replacements).toEqual({ fin: 'FINALIZADO' });
    expect(opts.type).toBe('SELECT');
  });

  test('obtener devuelve la fila o null', async () => {
    sequelize.query.mockResolvedValueOnce([{ id: 56 }]).mockResolvedValueOnce([]);
    expect(await repo.obtener(56)).toEqual({ id: 56 });
    expect(sequelize.query.mock.calls[0][1].replacements).toEqual({ id: 56 });
    expect(await repo.obtener(99)).toBeNull();
  });

  test('el SELECT de homenajes trae asistencia_id', async () => {
    sequelize.query.mockResolvedValue([]);
    await repo.listarEnCurso();
    const sql = sequelize.query.mock.calls[0][0];
    const columnas = sql.slice(sql.indexOf('SELECT'), sql.indexOf('FROM'));
    expect(columnas).toMatch(/\bh\.asistencia_id\b/);
  });

  test('exequiasDe sin asistencias devuelve [] sin consultar', async () => {
    expect(await repo.exequiasDe([])).toEqual([]);
    expect(sequelize.query).not.toHaveBeenCalled();
  });

  test('exequiasDe excluye las canceladas, da fecha y hora como texto y ordena por fecha y hora', async () => {
    sequelize.query.mockResolvedValue([{ asistencia_id: 3 }]);
    expect(await repo.exequiasDe([3, 4])).toEqual([{ asistencia_id: 3 }]);
    const [sql, opts] = sequelize.query.mock.calls[0];
    const plano = sql.replace(/\s+/g, ' ');
    expect(plano).toMatch(/FROM exequias e/);
    expect(plano).toMatch(/e\.asistencia_id IN \(:ids\)/);
    expect(plano).toMatch(/e\.estado <> :cancelada/);
    expect(plano).toMatch(/DATE_FORMAT\(e\.fecha, '%Y-%m-%d'\) AS fecha/);
    expect(plano).toMatch(/TIME_FORMAT\(e\.hora, '%H:%i'\) AS hora/);
    expect(plano).toMatch(/e\.lugar, e\.parroquia/);
    expect(plano).toMatch(/ORDER BY e\.fecha IS NULL, e\.fecha, e\.hora IS NULL, e\.hora, e\.id/);
    expect(opts.replacements).toEqual({ ids: [3, 4], cancelada: 'CANCELADA' });
    expect(opts.type).toBe('SELECT');
  });

  test('las consultas solo leen', async () => {
    sequelize.query.mockResolvedValue([]);
    await repo.listarEnCurso();
    await repo.obtener(1);
    await repo.exequiasDe([1]);
    for (const [sql] of sequelize.query.mock.calls) {
      expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|REPLACE|ALTER)\b/i);
    }
  });

  test('estaEnCurso', () => {
    expect(repo.estaEnCurso({ estado: 'ABIERTO' })).toBe(true);
    expect(repo.estaEnCurso({ estado: 'SALIDA_REGISTRADA' })).toBe(true);
    expect(repo.estaEnCurso({ estado: 'FINALIZADO' })).toBe(false);
    expect(repo.estaEnCurso(null)).toBe(false);
  });

  test('asistenciasConContrato devuelve los ids de las asistencias con ese contrato', async () => {
    sequelize.query.mockResolvedValue([{ id: 550 }, { id: 551 }]);
    expect(await repo.asistenciasConContrato('42662')).toEqual([550, 551]);
    const [sql, opts] = sequelize.query.mock.calls[0];
    expect(sql).toMatch(/SELECT a\.id FROM asistencias a WHERE a\.contrato = :contrato/);
    expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/i);
    expect(opts.replacements).toEqual({ contrato: '42662' });
    expect(opts.type).toBe('SELECT');
  });

  test('solicitanteDeContrato toma la asistencia más reciente del contrato con nombre o teléfono', async () => {
    sequelize.query.mockResolvedValue([{ nombre_contacto: 'ANA RUIZ', telefono_contacto: '3001112233' }]);
    expect(await repo.solicitanteDeContrato('42662')).toEqual({ nombre_contacto: 'ANA RUIZ', telefono_contacto: '3001112233' });
    const [sql, opts] = sequelize.query.mock.calls[0];
    const plano = sql.replace(/\s+/g, ' ');
    expect(plano).toMatch(/SELECT a\.nombre_contacto, a\.telefono_contacto FROM asistencias a/);
    expect(plano).toMatch(/WHERE a\.contrato = :contrato/);
    expect(plano).toMatch(/TRIM\(COALESCE\(a\.nombre_contacto, ''\)\) <> '' OR TRIM\(COALESCE\(a\.telefono_contacto, ''\)\) <> ''/);
    expect(plano).toMatch(/ORDER BY a\.id DESC LIMIT 1/);
    expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/i);
    expect(opts).toEqual({ replacements: { contrato: '42662' }, type: 'SELECT' });
  });

  test('solicitanteDeContrato sin asistencias con datos devuelve null', async () => {
    sequelize.query.mockResolvedValue([]);
    expect(await repo.solicitanteDeContrato('42662')).toBeNull();
  });

  test('registradosEntre trae los servicios del rango, en curso o terminados, con tope', async () => {
    sequelize.query.mockResolvedValue([{ id: 3 }]);
    await expect(repo.registradosEntre('2026-12-01 00:00:00', '2026-12-10 23:59:59', 2001)).resolves.toEqual([{ id: 3 }]);
    const [sql, opts] = sequelize.query.mock.calls[0];
    expect(sql).toMatch(/FROM homenajes_sala h/);
    expect(sql).toMatch(/WHERE h\.created_at BETWEEN :inicio AND :fin/);
    expect(sql).not.toMatch(/h\.estado/);
    expect(sql).toMatch(/DATE_FORMAT\(h\.created_at, '%Y-%m-%d %H:%i:%s'\) AS ingreso/);
    expect(sql).toMatch(/s\.id AS sede_id, s\.nombre AS sede_nombre, sv\.nombre AS sala_nombre/);
    expect(sql).toMatch(/a\.contrato, a\.nombre_ser_querido/);
    expect(sql).toMatch(/ORDER BY h\.created_at DESC, h\.id DESC/);
    expect(sql).toMatch(/LIMIT :tope/);
    expect(opts).toEqual({
      replacements: { inicio: '2026-12-01 00:00:00', fin: '2026-12-10 23:59:59', tope: 2001 },
      type: 'SELECT'
    });
  });
});
