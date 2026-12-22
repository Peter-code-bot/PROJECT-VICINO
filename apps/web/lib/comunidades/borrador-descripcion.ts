/**
 * La descripcion que se escribe en Administrar sobrevive a que la pagina se
 * vuelva a cargar: «Actualizar», el boton de los avisos de esa pantalla, la
 * borraba. Vive en sessionStorage: en esta pestaña y hasta cerrarla, como lo
 * escrito en un hilo de WhatsApp (lib/whatsapp/borrador.ts).
 */

const clave = (communityId: string, userId: string) => `vicino:borrador-descripcion:${communityId}:${userId}`;

/** null si no hay nada pendiente. "" es haberla borrado entera. */
export function leerDescripcionPendiente(communityId: string, userId: string): string | null {
  try {
    return sessionStorage.getItem(clave(communityId, userId));
  } catch {
    return null;
  }
}

/** Con null deja de haber algo pendiente. */
export function recordarDescripcionPendiente(communityId: string, userId: string, texto: string | null): void {
  try {
    if (texto === null) sessionStorage.removeItem(clave(communityId, userId));
    else sessionStorage.setItem(clave(communityId, userId), texto);
  } catch {
    // Sin almacenamiento no sobrevive; la pantalla funciona igual.
  }
}
