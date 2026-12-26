import { getChatOperations } from "@/app/(marketplace)/chat/sales-actions";

/**
 * Las ventas de un chat, por su ruta y no llamando a la acción. Next manda las acciones de una en una: una lectura que
 * se queda colgada por la señal detendría el mensaje que se manda después. Como app/api/chat/read.
 */
export async function POST(request: Request): Promise<Response> {
  const headers = { "Cache-Control": "no-store" };
  if (request.headers.get("origin") !== new URL(request.url).origin) {
    return Response.json({ error: "origen" }, { status: 403, headers });
  }
  let pedido: unknown;
  try {
    pedido = await request.json();
  } catch {
    return Response.json({ error: "datos" }, { status: 400, headers });
  }
  // Ella revisa lo que recibe y quién pregunta, y no lanza: lo que falle va en `error`.
  return Response.json(await getChatOperations(pedido as Parameters<typeof getChatOperations>[0]), { headers });
}
