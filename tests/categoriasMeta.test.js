const { CATEGORIAS_FUERA_DE_META, sumaALaMeta } = require('../src/sv/utils/categoriasMeta');

describe('sumaALaMeta', () => {
  test('la lista fija es CYM y POLIZA INTEGRAL', () => {
    expect(CATEGORIAS_FUERA_DE_META).toEqual(['CYM', 'POLIZA INTEGRAL']);
  });

  test.each(['CYM', 'cym', ' Cym ', 'Póliza integral', 'POLIZA  INTEGRAL', ' póliza integral ', 'PÓLIZA\tINTEGRAL'])(
    '"%s" no suma a la meta', (c) => {
      expect(sumaALaMeta(c)).toBe(false);
    });

  test.each(['Póliza integral familiar', 'Mausoleos', 'CYM 2', '', null, undefined])('"%s" sí suma a la meta', (c) => {
    expect(sumaALaMeta(c)).toBe(true);
  });
});
