import type { NextRequest } from "next/server";
import { getChatProducts, selectChatProduct } from "@/app/(marketplace)/chat/actions";
import { atender } from "@/lib/net/atender";

/**
 * El producto del que se habla en un chat. Va por su ruta y no llamando a la acción por lo mismo que sus ventas
 * (app/api/chat/operaciones): una acción colgada por la señal detendría el mensaje que se manda después.
 */
export async function POST(request: NextRequest): Promise<Response> {
  // Los que se pueden elegir. Ella revisa lo que recibe y quién pregunta, y no lanza: lo que falle va en `error`.
  return atender(request, (pedido) => getChatProducts(pedido as Parameters<typeof getChatProducts>[0]));
}

/** Elige otro. */
export async function PATCH(request: NextRequest): Promise<Response> {
  return atender(request, (pedido) => selectChatProduct(pedido as Parameters<typeof selectChatProduct>[0]));
}
