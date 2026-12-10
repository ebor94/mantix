/**
 * Categorías del presupuesto que no suman a la meta del asesor.
 * Se siguen cargando y se ven aparte; su nombre se compara sin tildes, sin mayúsculas
 * y sin espacios de más. Para agregar otra, se suma a la lista y se despliega.
 */
const CATEGORIAS_FUERA_DE_META = ['CYM', 'POLIZA INTEGRAL'];

const normalizar = (s) => String(s ?? '').normalize('NFD').replace(/\p{M}/gu, '')
  .toUpperCase().trim().replace(/\s+/g, ' ');

const sumaALaMeta = (categoria) => !CATEGORIAS_FUERA_DE_META.includes(normalizar(categoria));

module.exports = { CATEGORIAS_FUERA_DE_META, sumaALaMeta };
