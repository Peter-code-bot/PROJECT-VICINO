import type { NextRequest } from "next/server";
import { cancelSale, confirmSale, createSaleConfirmation, respondPurchaseIntent } from "@/app/(marketplace)/chat/actions";
import { getChatOperations } from "@/app/(marketplace)/chat/sales-actions";
import type { RespuestaAOperacion } from "@/lib/chat/responder-operacion";
import { atender } from "@/lib/net/atender";

/**
 * Las ventas de un chat, por su ruta y no llamando a la acción. Next manda las acciones de una en una: una que se queda
 * colgada por la señal detendría el mensaje que se manda después. Como app/api/chat/read.
 */
export async function POST(request: NextRequest): Promise<Response> {
  // Ella revisa lo que recibe y quién pregunta, y no lanza: lo que falle va en `error`.
  return atender(request, (pedido) => getChatOperations(pedido as Parameters<typeof getChatOperations>[0]));
}

/** Propone una venta. Repetirla con la misma clave no crea otra. */
export async function PUT(request: NextRequest): Promise<Response> {
  return atender(request, (pedido) => createSaleConfirmation(pedido as Parameters<typeof createSaleConfirmation>[0]));
}

/** Lo que alguien contesta en una venta: la acepta, la confirma, la rechaza o la cancela. */
export async function PATCH(request: NextRequest): Promise<Response> {
  return atender(request, (pedido) => responder(pedido as RespuestaAOperacion | null));
}

/** Cada acción revisa sus datos y quién la pide. */
async function responder(respuesta: RespuestaAOperacion | null): Promise<object> {
  const { accion, solicitud, venta, propuesta }: Partial<RespuestaAOperacion> = respuesta ?? {};
  if (accion === "accept" && solicitud) return respondPurchaseIntent({ ...propuesta, messageId: solicitud, action: "aceptar" });
  if (accion === "confirm" && venta) return confirmSale(venta);
  if (accion === "reject" && venta) return cancelSale(venta, "Operación cerrada desde el chat");
  if (accion === "reject" && solicitud) return respondPurchaseIntent({ messageId: solicitud, action: "rechazar" });
  return { error: "Esta acción ya no está disponible." };
}
