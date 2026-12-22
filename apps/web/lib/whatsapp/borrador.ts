/**
 * Lo escrito en un hilo de WhatsApp sobrevive a que la pagina se recargue.
 *
 * Next recarga la pagina entera cuando un refresco falla por la red, y con ella se iba la
 * respuesta a medio escribir. Vive en sessionStorage: en esta pestaña y hasta cerrarla.
 */

/** Una respuesta que quiza salio, y la hora del ultimo mensaje que se veia al mandarla. */
export interface EnvioDudoso {
  texto: string;
  desde: number;
}

export interface Borrador {
  texto: string;
  envio: EnvioDudoso | null;
}

const clave = (conversacionId: string) => `vicino:borrador-whatsapp:${conversacionId}`;

export function leerBorrador(conversacionId: string): Borrador | null {
  try {
    return JSON.parse(sessionStorage.getItem(clave(conversacionId)) ?? "null") as Borrador | null;
  } catch {
    return null;
  }
}

export function guardarBorrador(conversacionId: string, borrador: Borrador): void {
  try {
    if (borrador.texto) sessionStorage.setItem(clave(conversacionId), JSON.stringify(borrador));
    else sessionStorage.removeItem(clave(conversacionId));
  } catch {
    // Sin almacenamiento no hay borrador; el hilo funciona igual.
  }
}
