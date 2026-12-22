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

import { sanearEvento, type EventoSaneable } from "./saneo-ubicacion";

const RUIDO_CONOCIDO = /ResizeObserver loop|Non-Error promise rejection captured/;

/**
 * Como llega a Sentry una metrica de fondo que no contesto en sus 4 a 8 s. La
 * persona no ve nada; sirve para saber si esas consultas se volvieron lentas.
 */
export const METRICA_LENTA = "TimeoutError: VICINO_METRICA_TIMEOUT";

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

/** Lo que isError de @sentry/core cuenta como error, por su etiqueta. */
const ETIQUETAS_DE_ERROR = new Set(["[object Error]", "[object Exception]", "[object DOMException]", "[object WebAssembly.Exception]"]);

/**
 * isRedirectNavigationError de @sentry/nextjs 10.75.2
 * (build/cjs/common/nextNavigationErrorUtils.js), con su isError: un error con
 * digest "NEXT_REDIRECT;...", que es lo que Next arma siempre. Una excepcion que
 * no se deja leer no lo es: asi decide el respaldo del texto, como en la web
 * cuando falla el instanceof.
 */
function esRedireccionDeNext(excepcion: unknown): boolean {
  try {
    const esError = ETIQUETAS_DE_ERROR.has(Object.prototype.toString.call(excepcion)) || excepcion instanceof Error;
    if (!esError) return false;
    const digest = (excepcion as { digest?: unknown }).digest;
    return typeof digest === "string" && digest.startsWith("NEXT_REDIRECT;");
  } catch {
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
 * CAPACITOR-2 en iOS y CAPACITOR-7 en Android. Aqui va el criterio de la web, el
 * mismo filtro de @sentry/nextjs: la excepcion original es un error con digest
 * "NEXT_REDIRECT;..." (esRedireccionDeNext). Si no lo es, o no llega, su mismo
 * respaldo: el texto exacto "NEXT_REDIRECT" en exception.values[0], que en
 * Sentry es la causa mas interna.
 *
 * Si la excepcion o el evento no se dejan leer (un Proxy que lanza), el filtro
 * de la web lanza; este no: decide el texto y, si no, el evento sale saneado.
 *
 * No usa esNavegacionDeNext (lib/next-navigation-error.ts), que decide que se
 * relanza en los catch de la app y es laxa a proposito: tambien acepta un digest
 * sin ";" y el NEXT_NOT_FOUND viejo. Relanzar de mas no rompe nada; aqui, tirar
 * de mas es perder un error de verdad.
 */
export function esAvisoDeRedireccion(evento: EventoDeError, pista?: PistaDeError): boolean {
  try {
    if (esRedireccionDeNext(pista?.originalException)) return true;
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
