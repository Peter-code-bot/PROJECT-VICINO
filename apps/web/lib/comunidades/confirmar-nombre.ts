/**
 * Confirmacion de "Eliminar comunidad": quien administra escribe el nombre de
 * la comunidad y el boton solo se activa cuando coincide.
 *
 * Solo cuentan las letras y los numeros, sin mayusculas ni tildes. La
 * confirmacion existe para frenar un toque accidental, no para hacer un examen
 * de ortografia: en el celular el teclado pone mayuscula al inicio y quita o
 * agrega tildes solo, y un "Mercado San Jose" contra "Mercado San José" que no
 * deja eliminar solo frustra. Los emojis y los signos raros, ademas, puede que
 * ni esten en ese teclado. Lo que si exige es escribir el nombre completo: un
 * prefijo o un nombre vacio no cuentan.
 */

/** Un emoji, su tono de piel y las banderas. */
const EMOJI = /\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}/gu;

/**
 * Lo que no se ve, como lo que une a varios emojis o los vuelve de color, y la
 * tecla que rodea a un numero. Se quita sin dejar hueco: 1️⃣2️⃣ se lee 12.
 */
const SIN_HUECO = /[\p{Default_Ignorable_Code_Point}\u20e3]/gu;

/**
 * De aqui salen lo que se pide y lo que se compara: si cada uno quitara lo
 * suyo, escribir lo pedido no confirmaria. Va antes de NFKD, que vuelve letras
 * a algunos signos (ℹ, ™).
 */
function sinEmojis(texto: string): string {
  return texto.replace(SIN_HUECO, "").replace(EMOJI, " ");
}

const ENTRE_PALABRAS = /[^\p{L}\p{M}\p{N}]+/u;

export function normalizarNombreConfirmacion(texto: string): string {
  return sinEmojis(texto)
    // NFKD tambien deja en letras normales las de adorno, que ningun teclado trae.
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLocaleLowerCase("es-MX")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** Sin una sola letra que comparar ("🌳🌳🌳"), cuentan los signos tal cual. */
function soloSignos(texto: string): string {
  return texto.replace(/\p{Variation_Selector}|\s/gu, "");
}

export function nombreConfirmado(escrito: string, nombre: string): boolean {
  const esperado = normalizarNombreConfirmacion(nombre);
  if (esperado) return normalizarNombreConfirmacion(escrito) === esperado;
  return soloSignos(nombre) !== "" && soloSignos(escrito) === soloSignos(nombre);
}

/** El nombre como se pide: sin los emojis, que no hace falta escribir. */
export function nombreParaEscribir(nombre: string): string {
  const pedido = sinEmojis(nombre).replace(/\s+/g, " ").trim();
  return normalizarNombreConfirmacion(pedido) ? pedido : nombre;
}

/** Lo que le falta a lo escrito para confirmar, o null si no se ha escrito nada o si ya coincide. */
export function loQueFalta(escrito: string, nombre: string): string | null {
  if (!escrito.trim() || nombreConfirmado(escrito, nombre)) return null;
  const pedido = nombreParaEscribir(nombre);
  const llevo = normalizarNombreConfirmacion(escrito);
  const esperado = normalizarNombreConfirmacion(nombre);
  const palabras = pedido.split(ENTRE_PALABRAS).filter(Boolean);
  if (esperado && esperado.startsWith(llevo) && palabras.length === esperado.split(" ").length) {
    // La ultima palabra solo cuenta si ya esta entera.
    const enteras = llevo.split(" ").length - (esperado[llevo.length] === " " ? 0 : 1);
    return `Falta: ${palabras.slice(enteras).join(" ")}`;
  }
  return `No es igual. Escríbelo así: ${pedido}`;
}
