/**
 * Interruptor de la bandeja unificada (chat multicuentas). Solo el valor "1"
 * enciende la funcion; con cualquier otro todo queda como antes: no se crea
 * ningun cliente por cuenta y el llavero no corre.
 *
 * La referencia a process.env es LITERAL a proposito: Next solo sustituye
 * NEXT_PUBLIC_* en el bundle del navegador cuando aparece escrita completa.
 */
export function bandejaUnificadaActiva(): boolean {
  return process.env.NEXT_PUBLIC_VICINO_BANDEJA_UNIFICADA === "1";
}
