/**
 * Rutas donde Session Replay no graba (Pago al recibir, B15).
 *
 * En /pagar el formulario de la tarjeta vive en un iframe de Stripe que Replay
 * no graba, pero el resto de la pagina lleva el monto, la orden y lo que el
 * comprador teclea fuera del iframe. No hace falta grabarlo para depurar, asi
 * que ahi Replay no arranca y, si ya venia grabando de otra ruta, la pantalla
 * lo detiene al montar.
 *
 * En /borrado-de-datos/[codigo] el enlace para escribirnos lleva el codigo de la
 * solicitud en el asunto, y el saneo de la grabacion no revisa un mailto:.
 *
 * Tampoco donde se inicia sesion para llegar a una de esas (/login?next=/pagar/…):
 * al entrar, el servidor manda directo al destino y de ese paso Next no avisa.
 */
export function rutaSinReplay(pathname: string, search = ""): boolean {
  if (pathname === "/pagar" || pathname.startsWith("/pagar/") || pathname.startsWith("/borrado-de-datos/")) return true;
  const destino = new URLSearchParams(search).get("next");
  if (!destino) return false;
  // El destino puede llevar otro adentro: /login?next=/confirmar-cuenta?next=/pagar/…
  const [ruta = "", consulta] = destino.split(/[?#]/, 2);
  return rutaSinReplay(ruta, consulta);
}
