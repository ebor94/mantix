// Dueño del vehículo: EMPRESA (por defecto) o PROVEEDOR con el nombre de su empresa.
// Portería lee estas columnas para registrar como proveedor de asistencias un carro
// de proveedor que está en la flota de H360 solo para asignarlo a exequias.

jest.mock('../../config/db', () => ({ query: jest.fn(), getConnection: jest.fn() }));

const db = require('../../config/db');
const { crear, actualizar } = require('../vehiculos.controller');

function resFalso() {
  return {
    codigo: 200,
    cuerpo: undefined,
    status(c) { this.codigo = c; return this },
    json(b)   { this.cuerpo = b; return this },
  };
}

const insertado = () => db.query.mock.calls.find(c => /INSERT INTO vehiculos/.test(c[0]));
const updateEnviado = () => {
  const llamada = db.query.mock.calls.find(c => /UPDATE vehiculos SET \?/.test(c[0]));
  return llamada ? llamada[1][0] : null;
};

beforeEach(() => { db.query.mockReset() });

describe('crear', () => {
  function baseVacia() {
    db.query
      .mockResolvedValueOnce([[]])                       // SELECT duplicado
      .mockResolvedValueOnce([{ insertId: 7 }])          // INSERT
      .mockResolvedValueOnce([[{ id: 7 }]]);             // SELECT final
  }

  test('sin propietario queda como EMPRESA y sin empresa de proveedor', async () => {
    baseVacia();
    const res = resFalso();
    await crear({ body: { placa: 'abc-123' } }, res, jest.fn());
    expect(res.codigo).toBe(201);
    const [sql, valores] = insertado();
    expect(sql).toMatch(/propietario, proveedor_empresa/);
    expect(valores.slice(-2)).toEqual(['EMPRESA', null]);
  });

  test('un proveedor guarda el nombre de su empresa, recortado', async () => {
    baseVacia();
    const res = resFalso();
    await crear({ body: { placa: 'RKK-688', propietario: 'PROVEEDOR', proveedor_empresa: '  Transportes XYZ  ' } }, res, jest.fn());
    expect(res.codigo).toBe(201);
    expect(insertado()[1].slice(-2)).toEqual(['PROVEEDOR', 'Transportes XYZ']);
  });

  test('un proveedor sin empresa es 400 y no toca la base', async () => {
    const res = resFalso();
    await crear({ body: { placa: 'RKK-688', propietario: 'PROVEEDOR', proveedor_empresa: '   ' } }, res, jest.fn());
    expect(res.codigo).toBe(400);
    expect(res.cuerpo.mensaje).toBe('Indica la empresa del proveedor');
    expect(db.query).not.toHaveBeenCalled();
  });

  test('un propietario desconocido es 400', async () => {
    const res = resFalso();
    await crear({ body: { placa: 'RKK-688', propietario: 'OTRO' } }, res, jest.fn());
    expect(res.codigo).toBe(400);
    expect(res.cuerpo.mensaje).toBe('El propietario debe ser EMPRESA o PROVEEDOR');
  });

  test('una empresa de más de 150 caracteres es 400', async () => {
    const res = resFalso();
    await crear({ body: { placa: 'RKK-688', propietario: 'PROVEEDOR', proveedor_empresa: 'x'.repeat(151) } }, res, jest.fn());
    expect(res.codigo).toBe(400);
    expect(res.cuerpo.mensaje).toBe('La empresa del proveedor admite máximo 150 caracteres');
  });

  test('si el propietario es EMPRESA se descarta la empresa de proveedor', async () => {
    baseVacia();
    await crear({ body: { placa: 'abc-123', propietario: 'EMPRESA', proveedor_empresa: 'Sobra' } }, resFalso(), jest.fn());
    expect(insertado()[1].slice(-2)).toEqual(['EMPRESA', null]);
  });
});

describe('actualizar', () => {
  test('pasar a PROVEEDOR guarda la empresa', async () => {
    db.query
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([[{ id: 46 }]]);
    const res = resFalso();
    await actualizar({ params: { id: '46' }, body: { propietario: 'PROVEEDOR', proveedor_empresa: 'Transportes XYZ' } }, res, jest.fn());
    expect(res.codigo).toBe(200);
    expect(updateEnviado()).toEqual({ propietario: 'PROVEEDOR', proveedor_empresa: 'Transportes XYZ' });
  });

  test('volver a EMPRESA borra la empresa del proveedor', async () => {
    db.query
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([[{ id: 46 }]]);
    await actualizar({ params: { id: '46' }, body: { propietario: 'EMPRESA' } }, resFalso(), jest.fn());
    expect(updateEnviado()).toEqual({ propietario: 'EMPRESA', proveedor_empresa: null });
  });

  test('la empresa sola, sin el propietario, es 400', async () => {
    const res = resFalso();
    await actualizar({ params: { id: '46' }, body: { proveedor_empresa: 'Transportes XYZ' } }, res, jest.fn());
    expect(res.codigo).toBe(400);
    expect(res.cuerpo.mensaje).toBe('Indica el propietario junto con la empresa del proveedor');
    expect(db.query).not.toHaveBeenCalled();
  });

  test('PROVEEDOR sin empresa es 400', async () => {
    const res = resFalso();
    await actualizar({ params: { id: '46' }, body: { propietario: 'PROVEEDOR' } }, res, jest.fn());
    expect(res.codigo).toBe(400);
    expect(res.cuerpo.mensaje).toBe('Indica la empresa del proveedor');
  });
});
