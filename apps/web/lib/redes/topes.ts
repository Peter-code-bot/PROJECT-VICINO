import "server-only";

/**
 * Topes de tiempo para varias peticiones juntas: lo que se le espera a Meta en total, o a una
 * función entera. Cada petición tiene además el suyo.
 */

/** El mismo fetch, que además deja de esperar cuando se cumple el tope. */
export const fetchHasta = (tope: AbortSignal, hacerFetch: typeof fetch): typeof fetch => (direccion, opciones) =>
  hacerFetch(direccion, { ...opciones, signal: opciones?.signal ? AbortSignal.any([opciones.signal, tope]) : tope });

/** Termina cuando se cumple el tope. */
export const cumplido = (tope: AbortSignal): Promise<void> =>
  new Promise((listo) => {
    if (tope.aborted) listo();
    else tope.addEventListener("abort", () => listo(), { once: true });
  });

/**
 * Lo que dé la promesa, o el error del tope si se cumple antes. Es para lo que no se puede
 * cancelar, como una función de la base: sigue corriendo, y lo que conteste ya no se mira.
 */
export const antesDe = <T>(tope: AbortSignal, promesa: PromiseLike<T>) =>
  Promise.race([promesa, cumplido(tope).then((): never => { throw tope.reason; })]);
