import type { NextRequest } from "next/server";
import { anotarSinProxy } from "@/lib/net/anotar-sin-proxy";

/**
 * Contesta una petición de nuestra propia página con lo que diga una acción de servidor. Es el otro lado de
 * lib/net/pedir-con-tope.ts: la acción revisa los datos y quién los manda; aquí solo se mira que venga de VICINO, y se deja
 * anotado lo que anotaría el proxy.
 */
export async function atender(request: NextRequest, hacer: (pedido: unknown) => Promise<object>): Promise<Response> {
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
  const respuesta = await hacer(pedido);
  await anotarSinProxy(request, respuesta);
  return Response.json(respuesta, { headers });
}
