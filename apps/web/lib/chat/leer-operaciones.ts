import type { getChatOperations } from "@/app/(marketplace)/chat/sales-actions";
import { LIMITE_LECTURA_MS } from "@/lib/supabase/fetch-con-limite";

const RUTA = "/api/chat/operaciones";

/**
 * Lee las ventas de un chat. Va por su ruta porque una acción no se puede cortar, y mientras no contesta detiene a las
 * que siguen: el mensaje que se acaba de mandar. Aquí corta quien tenga `corte`, o el tope de cualquier otra lectura.
 */
export async function leerOperaciones(
  pedido: Parameters<typeof getChatOperations>[0],
  corte: AbortController,
): ReturnType<typeof getChatOperations> {
  const reloj = setTimeout(() => corte.abort(), LIMITE_LECTURA_MS);
  try {
    const respuesta = await fetch(RUTA, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(pedido),
      credentials: "same-origin",
      cache: "no-store",
      signal: corte.signal,
    });
    if (!respuesta.ok) throw new Error(`${RUTA} ${respuesta.status}`);
    return await respuesta.json();
  } finally {
    clearTimeout(reloj);
  }
}
