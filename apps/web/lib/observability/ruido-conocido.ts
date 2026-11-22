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
 * - Todo lo demas sale saneado (sanearEvento): sin coordenadas, sin la busqueda
 *   del panel de admin, sin cuerpos ni cookies. Nunca null por el saneo.
 */

import { sanearEvento, type EventoSaneable } from "./saneo-ubicacion";

const RUIDO_CONOCIDO = /ResizeObserver loop|Non-Error promise rejection captured/;

/** Lo que se lee de la pista (EventHint) que el SDK pasa a beforeSend. */
export interface PistaDeError {
  originalException?: unknown;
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

export function antesDeEnviarError<T extends EventoSaneable>(evento: T, pista?: PistaDeError): T | null {
  return esRuidoConocido(pista) ? null : sanearEvento(evento);
}
