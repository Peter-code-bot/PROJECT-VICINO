/**
 * La página que está abierta es de una versión anterior de VICINO y el servidor
 * ya no conoce la acción que llama.
 *
 * Next da a cada acción un identificador que depende de una llave guardada en la
 * caché de compilación. La llave dura 14 días como mucho: cuando cambia, o
 * cuando se compila sin caché, todos los identificadores cambian con ella. El
 * servidor contesta 409 con `x-nextjs-action-not-found` sin ejecutar nada, y
 * repetir el envío da lo mismo cuantas veces se haga. Recargar lo arregla.
 *
 * Se mira el nombre, que Next escribe a mano, y no
 * `unstable_isUnrecognizedActionError`, que puede cambiar entre versiones.
 */
export function esAccionDeOtraVersion(error: unknown): boolean {
  return (error as { name?: unknown } | null)?.name === "UnrecognizedActionError";
}
