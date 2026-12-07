/**
 * Quita del texto lo que parece una etiqueta HTML: cada `<` hasta el primer
 * `>` que lo sigue. Un `<` sin ningun `>` detras se queda como esta.
 *
 * Da el mismo resultado que la regex que usaba antes sendMessage, pero recorre
 * el texto una sola vez. No hay que volver a una regex aqui: la prueba de al
 * lado lo vigila en todo el codigo del servidor.
 *
 * No es la defensa contra XSS: el chat pinta el texto como texto plano y React
 * lo escapa. Solo evita guardar marcado que nadie va a ver.
 */
export function quitarEtiquetasHtml(texto: string): string {
  let limpio = "";
  let desde = 0;
  for (;;) {
    const abre = texto.indexOf("<", desde);
    if (abre === -1) break;
    const cierra = texto.indexOf(">", abre + 1);
    // Sin cierre ya no hay mas etiquetas: lo que queda se copia tal cual.
    if (cierra === -1) break;
    limpio += texto.slice(desde, abre);
    desde = cierra + 1;
  }
  return limpio + texto.slice(desde);
}
