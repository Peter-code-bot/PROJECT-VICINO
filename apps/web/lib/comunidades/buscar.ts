/** Lo que acepta buscar_comunidades. La caja no pide nada que la base vaya a rechazar. */
export const MIN_LETRAS_BUSCAR = 3;
export const MAX_LETRAS_BUSCAR = 60;
/** Lo más que da la base de una vez: con tantas, puede haber otras. */
export const TOPE_BUSCAR = 20;

/** Lo que la base quita antes de comparar: los acentos, la tecla alrededor de un número y lo que da color a un signo. */
const ENCIMA = /[\u0300-\u036f\u20e3\ufe0e\ufe0f]/g;

const sinEspaciosDeMas = (texto: string): string => texto.replace(/\s+/g, " ").trim();

/** Lo escrito sin espacios de más, o null si todavía no alcanza para buscar. */
export function textoABuscar(escrito: string): string | null {
  const texto = sinEspaciosDeMas(escrito);
  // Las letras se cuentan como en la base, que rechaza un texto más corto o más largo. Si así sobran (un ½ son tres), se
  // mandan las que caben.
  const letras = Array.from(sinEspaciosDeMas(texto.normalize("NFKD").replace(ENCIMA, "")));
  if (letras.length < MIN_LETRAS_BUSCAR) return null;
  return letras.length > MAX_LETRAS_BUSCAR ? letras.slice(0, MAX_LETRAS_BUSCAR).join("") : texto;
}
