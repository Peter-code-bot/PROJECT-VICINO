/**
 * Sentry nombra lo que alguien toca como
 * `ul.lista > li > button#id.clases[aria-label="…"][type="button"]`
 * (htmlTreeAsString, @sentry/browser-utils 10.75.2). En una lista de cuentas o
 * de chats, el aria-label, el title, el alt de la foto y el id dicen quien es la
 * persona. Quedan la etiqueta, las clases, type y name, que bastan para saber
 * que se toco.
 *
 * Lo escribe en las migas ui.*, en las mediciones de cada toque y de la carga
 * (saneo-ubicacion.ts) y en la grabacion de un error (saneo-replay.ts).
 */

/** El SDK no escapa el valor: termina en el `"]` tras el que sigue otro atributo, otro elemento o nada. */
const ATRIBUTO_CON_NOMBRE = /\[(?:aria-label|title|alt)="[\s\S]*?(?:"\](?=$| > |\[(?:type|name|title|alt)=")|$)/g;
const ID = /(^| > )([a-z][a-z0-9-]*)#[^\s.[]+/g;

/** Los atributos de las mediciones de la carga (LCP y CLS) cuyo valor nombra un elemento. */
export const ATRIBUTO_CON_ELEMENTO = /(?:^|\.)(?:lcp\.element|cls\.source\.\d+)$/;

/** La `category` de una miga, o la `op` de un span, que nombra un elemento. */
export function esDeInterfaz(tipo: unknown): boolean {
  return typeof tipo === "string" && tipo.startsWith("ui.");
}

export function sinNombreDeElemento(texto: string): string {
  return texto.replace(ATRIBUTO_CON_NOMBRE, "").replace(ID, "$1$2");
}
