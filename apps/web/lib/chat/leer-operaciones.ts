import type { getChatOperations } from "@/app/(marketplace)/chat/sales-actions";
import { pedirConTope } from "@/lib/net/pedir-con-tope";
import { LIMITE_LECTURA_MS } from "@/lib/supabase/fetch-con-limite";

/**
 * Lee las ventas de un chat. Va por su ruta porque una acción no se puede cortar, y mientras no contesta detiene a las
 * que siguen: el mensaje que se acaba de mandar. Aquí corta quien tenga `corte`, o el tope de cualquier otra lectura.
 */
export function leerOperaciones(
  pedido: Parameters<typeof getChatOperations>[0],
  corte: AbortController,
): ReturnType<typeof getChatOperations> {
  return pedirConTope("/api/chat/operaciones", pedido, { tope: LIMITE_LECTURA_MS, corte });
}
