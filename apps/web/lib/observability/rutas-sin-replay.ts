/**
 * Rutas donde Session Replay no graba (Pago al recibir, B15).
 *
 * En /pagar el formulario de la tarjeta vive en un iframe de Stripe que Replay
 * no graba, pero el resto de la pagina lleva el monto, la orden y lo que el
 * comprador teclea fuera del iframe. No hace falta grabarlo para depurar, asi
 * que ahi Replay no arranca y, si ya venia grabando de otra ruta, la pantalla
 * lo detiene al montar.
 */
export function rutaSinReplay(pathname: string): boolean {
  return pathname === "/pagar" || pathname.startsWith("/pagar/");
}
