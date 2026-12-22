/**
 * Deja cada salto de linea en un solo caracter.
 *
 * El texto de un <textarea> trae `\n`, pero al viajar en un FormData cada uno
 * se vuelve `\r\n`: lo que llenaba su campo llegaba mas largo y se rechazaba.
 * Va con `.overwrite()` y antes de medir, en los textos de varios renglones que
 * una accion lee de un FormData. Los que viajan como objeto no cambian.
 */
export function unificarSaltosDeLinea(texto: string): string {
  return texto.replace(/\r\n?/g, "\n");
}
