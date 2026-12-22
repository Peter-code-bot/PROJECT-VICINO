/**
 * Corta un texto sin partir un carácter por la mitad. `max` cuenta igual que en
 * slice (unidades UTF-16) y el resultado nunca lo pasa.
 *
 * Un emoji ocupa varias unidades: si el límite cae dentro, slice deja «�».
 * Array.from no basta, porque separa los de varias piezas y sale otro dibujo:
 * una persona en vez de la familia, o una letra suelta en vez de la bandera.
 */
export function cortarTexto(texto: string, max: number): string {
  if (texto.length <= max) return texto;
  return texto.slice(0, inicioDelCaracter(texto, max)).trimEnd();
}

/** Se crea en el primer corte y sirve para todos: crearlo cuesta más que cortar. */
let separador: Intl.Segmenter | undefined;

/** Dónde empieza el carácter que ocupa `posicion`: cortar ahí no parte ninguno. */
function inicioDelCaracter(texto: string, posicion: number): number {
  // Firefox no trae Intl.Segmenter hasta la 125 y sin esta salida la pantalla no
  // abriría. Ahí basta con no dejar medio emoji: los que pasan de 0xffff ocupan dos.
  if (typeof Intl.Segmenter !== "function") {
    return (texto.codePointAt(posicion - 1) ?? 0) > 0xffff ? posicion - 1 : posicion;
  }
  separador ??= new Intl.Segmenter("es", { granularity: "grapheme" });
  return separador.segment(texto).containing(posicion)?.index ?? posicion;
}
