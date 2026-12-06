/**
 * Si el texto conserva una huella de un dato sintetico (una coordenada, un
 * correo). Una huella de texto cuenta donde aparezca. Una numerica, como
 * "19.04", no cuenta dentro de una marca de tiempo del sobre: ni pegada a otro
 * digito (1796500019.045) ni como los segundos de una hora (10:30:19.045Z).
 * Antes, eso hacia fallar las pruebas de vez en cuando sin ninguna fuga.
 *
 * Si cuenta despues de un escape %XX: "%2219.0414" es "19.0414" entre comillas
 * dentro de una URL, y ese 2 no es parte del numero.
 */
export function quedaHuella(texto: string, huella: string): boolean {
  if (!/^\d/.test(huella)) return texto.includes(huella);
  const numero = huella.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const inicio = "(?:(?<!\\d)|(?<=%(?:25)*[0-9A-Fa-f]{2}))";
  const noEsHora = "(?<!\\d\\d:\\d\\d:)";
  return new RegExp(`${inicio}${noEsHora}${numero}`).test(texto);
}
