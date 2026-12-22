import { esAccionDeOtraVersion } from "@/lib/accion-de-otra-version";
import { esNavegacionDeNext } from "@/lib/next-navigation-error";

/** No se sabe si el cambio llegó a hacerse: el texto no puede decir que falló. */
export const MENSAJE_SIN_RESPUESTA =
  "No sabemos si el cambio se hizo. Recarga la página y compruébalo antes de repetirlo.";

/** El cambio no se hizo, y desde esta página no se va a poder: hay que volver a cargarla. */
export const MENSAJE_OTRA_VERSION =
  "VICINO se actualizó y esta página es de la versión anterior. Si escribiste algo, cópialo; luego actualízala e inténtalo de nuevo.";

/**
 * El aviso para quien atrapa el error por su cuenta, sin `sinLanzar`. Desde una
 * página de la versión anterior repetir no sirve, diga lo que diga `mensaje`.
 */
export function avisoDeCorte(error: unknown, mensaje: string): string {
  return esAccionDeOtraVersion(error) ? MENSAJE_OTRA_VERSION : mensaje;
}

/**
 * Espera una acción del servidor y devuelve `{ error }` si se cae a medias.
 *
 * Una acción contesta `{ error }` cuando dice que no, pero lanza si la petición
 * se corta, si la sesión venció o si la página es de una versión anterior. Sin
 * atraparlo, lo que venía después (apagar el botón, mostrar el motivo) no corre
 * y el diálogo se queda girando. Quien la llama pasa otro `mensaje` si repetir
 * la acción no hace daño. Con una página de la versión anterior repetir no sirve,
 * así que ahí no se usa.
 */
export async function sinLanzar<R>(
  accion: Promise<R>,
  mensaje: string = MENSAJE_SIN_RESPUESTA,
): Promise<R | { error: string }> {
  try {
    return await accion;
  } catch (error) {
    if (esNavegacionDeNext(error)) throw error;
    return { error: avisoDeCorte(error, mensaje) };
  }
}
