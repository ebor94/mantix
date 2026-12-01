const v = require('../src/sv/validations/crm.validation');

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const base = { gest_prosp_id: 1, gest_canal: 'presencial', gest_resultado_id: 3 };
const validar = (firma) => v.gestiones.create.validate({ ...base, firma }, { abortEarly: false, stripUnknown: true });

describe('validación de la firma en gestiones.create', () => {
  test('sin firma sigue siendo válida', () => {
    expect(v.gestiones.create.validate(base).error).toBeUndefined();
  });

  test('una firma PNG con nombre pasa, con el nombre recortado', () => {
    const { error, value } = validar({ imagen: PNG, nombre: '  Marta Gómez  ' });
    expect(error).toBeUndefined();
    expect(value.firma).toEqual({ imagen: PNG, nombre: 'Marta Gómez' });
  });

  test.each([
    ['sin el prefijo', PNG.replace('data:image/png;base64,', '')],
    ['con otro tipo', PNG.replace('image/png', 'image/jpeg')],
    ['con caracteres fuera de base64', 'data:image/png;base64,iVBOR$$w0KGgo='],
    ['un base64 válido que no es PNG', 'data:image/png;base64,R0lGODlhAQABAAAAACw='],
    ['de más de 300.000 caracteres', 'data:image/png;base64,' + 'A'.repeat(300000)]
  ])('rechaza la imagen %s', (_caso, imagen) => {
    const { error } = validar({ imagen, nombre: 'Marta' });
    expect(error).toBeDefined();
    expect(error.details.some((d) => d.path.join('.') === 'firma.imagen')).toBe(true);
  });

  test.each([['de 1 carácter', 'M'], ['de 151 caracteres', 'M'.repeat(151)], ['vacío', '   ']])('rechaza un nombre %s', (_caso, nombre) => {
    const { error } = validar({ imagen: PNG, nombre });
    expect(error).toBeDefined();
    expect(error.details.some((d) => d.path.join('.') === 'firma.nombre')).toBe(true);
  });

  test('la imagen y el nombre son obligatorios dentro de la firma', () => {
    const { error } = validar({});
    const campos = error.details.map((d) => d.path.join('.'));
    expect(campos).toEqual(expect.arrayContaining(['firma.imagen', 'firma.nombre']));
  });
});
