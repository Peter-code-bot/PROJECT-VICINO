/**
 * `beforeSend` de los errores de JS, el mismo en la web (instrumentation-client.ts)
 * y en la app nativa (sentry-nativo.ts), que corre esa misma web dentro de un
 * WebView de Chromium o WebKit.
 *
 * Dos cosas, en este orden:
 * - El ruido conocido no se manda: no representa fallos de la app y gasta la
 *   cuota de 5K errores al mes. "ResizeObserver loop" lo emite el navegador
 *   cuando un observador no alcanza a entregar en un cuadro; "Non-Error promise
 *   rejection captured" es un rechazo con algo que no es un Error, sin pila.
 *   Tampoco el aviso de redirect() de Next (esAvisoDeRedireccion).
 * - Todo lo demas sale saneado (sanearEvento): sin coordenadas, sin la busqueda
 *   del panel de admin, sin cuerpos ni cookies. Nunca null por el saneo.
 */

import { esNavegacionDeNext } from "../next-navigation-error";
import { sanearEvento, type EventoSaneable } from "./saneo-ubicacion";

const RUIDO_CONOCIDO = /ResizeObserver loop|Non-Error promise rejection captured/;

/** Lo que se lee de la pista (EventHint) que el SDK pasa a beforeSend. */
export interface PistaDeError {
  originalException?: unknown;
}

/** El evento que llega a beforeSend: lo que lee sanearEvento y la excepcion. */
export interface EventoDeError extends EventoSaneable {
  exception?: unknown;
}

export function esRuidoConocido(pista?: PistaDeError): boolean {
  try {
    const excepcion = pista?.originalException;
    const mensaje = excepcion instanceof Error ? excepcion.message : String(excepcion ?? "");
    return RUIDO_CONOCIDO.test(mensaje);
  } catch {
    // String() de un objeto sin prototipo revienta: no es ruido conocido, se manda saneado.
    return false;
  }
}

/**
 * El aviso con el que redirect() de Next sale de una Server Action. Al publicar
 * o editar, Next navega a la ficha y ademas rechaza la promesa de la accion con
 * este aviso, que React reporta como error global aunque nada fallo.
 *
 * En la web lo tira @sentry/nextjs (NextRedirectErrorFilter). La app no carga
 * ese SDK (instrumentation-client.ts), asi que alli llegaba a Sentry como error:
 * CAPACITOR-2 en iOS y CAPACITOR-7 en Android. Como la web, se mira el digest de
 * la excepcion original, con esNavegacionDeNext: acepta cualquier digest que
 * empiece por NEXT_REDIRECT (la web exige "NEXT_REDIRECT;", que es lo que Next
 * siempre arma) y tambien el NEXT_NOT_FOUND viejo, que Next 16 ya no lanza. Sin
 * excepcion original, el mismo respaldo que la web: el texto exacto
 * "NEXT_REDIRECT" en la primera excepcion del evento.
 */
export function esAvisoDeRedireccion(evento: EventoDeError, pista?: PistaDeError): boolean {
  try {
    if (esNavegacionDeNext(pista?.originalException)) return true;
    const excepcion = evento.exception;
    const valores = typeof excepcion === "object" && excepcion !== null ? (excepcion as { values?: unknown }).values : undefined;
    const primera: unknown = Array.isArray(valores) ? valores[0] : undefined;
    return typeof primera === "object" && primera !== null && (primera as { value?: unknown }).value === "NEXT_REDIRECT";
  } catch {
    // Un evento con forma rara no se tira por eso: se manda saneado.
    return false;
  }
}

export function antesDeEnviarError<T extends EventoDeError>(evento: T, pista?: PistaDeError): T | null {
  return esRuidoConocido(pista) || esAvisoDeRedireccion(evento, pista) ? null : sanearEvento(evento);
}
