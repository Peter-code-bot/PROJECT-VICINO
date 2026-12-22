/**
 * Quita del texto lo que parece una etiqueta HTML: de cada `<` seguido de una
 * letra, `/` o `!` hasta el primer `>`. En «cuesta <500 pero >200» no hay
 * ninguna, asi que se queda igual. Un `<` sin ningun `>` detras tambien.
 *
 * Si hay varios `<` pegados se van juntos: quitar solo el ultimo podria dejar
 * armada otra etiqueta con lo que sigue.
 *
 * Recorre el texto una sola vez. No hay que volver a una regex aqui: la prueba de
 * al lado lo vigila en todo el codigo del servidor.
 *
 * No es la defensa contra XSS: el chat pinta el texto como texto plano y React
 * lo escapa. Solo evita guardar marcado que nadie va a ver.
 */
export function quitarEtiquetasHtml(texto: string): string {
  let limpio = "";
  let desde = 0;
  let buscar = 0;
  for (;;) {
    const abre = texto.indexOf("<", buscar);
    if (abre === -1) break;
    buscar = abre + 1;
    while (texto[buscar] === "<") buscar += 1;
    if (!puedeAbrirEtiqueta(texto.charAt(buscar))) continue;
    const cierra = texto.indexOf(">", buscar);
    // Sin cierre ya no hay mas etiquetas: lo que queda se copia tal cual.
    if (cierra === -1) break;
    limpio += texto.slice(desde, abre);
    desde = cierra + 1;
    buscar = desde;
  }
  return limpio + texto.slice(desde);
}

function puedeAbrirEtiqueta(c: string): boolean {
  return (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || c === "/" || c === "!";
}
