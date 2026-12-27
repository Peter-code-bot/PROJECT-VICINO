import type { getChatProducts, selectChatProduct } from "@/app/(marketplace)/chat/actions";
import { TOPE_ACCION_MS } from "@/lib/auth/con-tope";
import { pedirConTope } from "@/lib/net/pedir-con-tope";
import { LIMITE_LECTURA_MS } from "@/lib/supabase/fetch-con-limite";

const RUTA = "/api/chat/producto";

/** Los productos que se pueden elegir en un chat. La corta quien tenga `corte`, o el tope de cualquier otra lectura. */
export function leerCatalogo(
  pedido: Parameters<typeof getChatProducts>[0],
  corte: AbortController,
): ReturnType<typeof getChatProducts> {
  return pedirConTope(RUTA, pedido, { tope: LIMITE_LECTURA_MS, corte });
}

/** Cambia el producto del chat. Si se corta o se vence, lanza: no se sabe si cambió, y eso lo dice volver a leer el chat. */
export function elegirProducto(
  pedido: Parameters<typeof selectChatProduct>[0],
): ReturnType<typeof selectChatProduct> {
  return pedirConTope(RUTA, pedido, { metodo: "PATCH", tope: TOPE_ACCION_MS });
}
