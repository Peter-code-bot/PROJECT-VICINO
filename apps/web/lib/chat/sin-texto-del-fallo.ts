/**
 * Las acciones del chat de otra cuenta, sin mostrar nunca el texto de un
 * fallo. Lo usa app/(marketplace)/chat/[id]/chat-window.tsx; sin React, para
 * probarlo con node:test.
 */
import type { AccionesDelChat } from "./acciones-de-otra-cuenta";

// Los avisos que el chat ya da cuando algo falla sin un texto para la persona.
export const AVISO_ENVIAR = "No se pudo enviar el mensaje";
/** El de useInfiniteCursor cuando la accion rechaza sin mensaje. */
export const AVISO_ANTERIORES = "No se pudo cargar mas contenido";

/**
 * Su adaptador rechaza cuando el llavero no da token (sin_red, en_cambio,
 * activa), sin red o con un 5xx, y ese mensaje no es para la persona: seria
 * «Sesion de cuenta no disponible (sin_red)». El rechazo pasa a ser el aviso
 * generico. Los { error } que resuelve al enviar (sesion vencida, cuenta que ya
 * no esta, demasiadas solicitudes) ya vienen redactados y pasan tal cual.
 * Cargar anteriores no va por la ruta: lee con el cliente de la cuenta, y
 * PostgREST resuelve un fallo de red o del llavero como { error: "<nombre>:
 * <mensaje>" }, asi que ahi todo error es el generico.
 */
export function sinTextoDelFallo(acciones: AccionesDelChat): AccionesDelChat {
  return {
    async enviar(...args) {
      try {
        return await acciones.enviar(...args);
      } catch {
        return { error: AVISO_ENVIAR };
      }
    },
    async anteriores(...args) {
      try {
        const resultado = await acciones.anteriores(...args);
        return resultado.error ? { ...resultado, error: AVISO_ANTERIORES } : resultado;
      } catch {
        return { items: [], nextCursor: null, error: AVISO_ANTERIORES };
      }
    },
  };
}
