import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/types/database.types";
import { chatOperationSchema, type ChatOperation } from "./operations";
import { confirmarAntesDe } from "./plazo-de-confirmacion";

/**
 * La última venta de un chat que ya no se puede leer (un bloqueo, una cuenta oculta). get_chat_operations no la da, y
 * sin ella nadie podría cerrar la que quedó por confirmar: confirmarla no se puede, cancelarla sí. Lanza si no se leyó.
 */
export async function ventaSinConversacion(supabase: SupabaseClient<Database>, chatId: string): Promise<ChatOperation | null> {
  const { data: venta, error } = await supabase
    .from("sale_confirmations")
    .select(
      "id, purchase_intent_message_id, product_id, buyer_id, seller_id, initiated_by, status, precio_acordado, cantidad, notas, terms_snapshot, buyer_confirmed, seller_confirmed, created_at, completed_at, cancelled_at, cancel_reason",
    )
    .eq("chat_id", chatId)
    // Con Pago al recibir se cierra desde su pago.
    .eq("modo_cobro", "directo")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  if (!venta) return null;

  // Las de antes no guardaron lo acordado: se arma igual que en get_chat_operations.
  const acordado = (venta.terms_snapshot ?? {
    title: "Producto de la operación", price: venta.precio_acordado, quantity: venta.cantidad, notes: venta.notas,
  }) as { [campo: string]: Json | undefined };
  const solicitud = venta.purchase_intent_message_id;
  const pendiente = venta.status === "pending_confirmation";
  return chatOperationSchema.parse({
    id: venta.id,
    intentMessageId: solicitud,
    saleId: venta.id,
    status: pendiente && solicitud ? "accepted" : venta.status,
    source: solicitud ? "purchase" : "manual",
    productId: venta.product_id,
    title: acordado.title ?? "Producto",
    kind: acordado.kind ?? "product",
    price: acordado.price ?? null,
    quantity: acordado.quantity ?? 1,
    notes: acordado.notes ?? null,
    buyerId: venta.buyer_id,
    sellerId: venta.seller_id,
    initiatedBy: venta.initiated_by,
    buyerConfirmed: venta.buyer_confirmed ?? false,
    sellerConfirmed: venta.seller_confirmed ?? false,
    createdAt: venta.created_at,
    completedAt: venta.completed_at,
    cancelledAt: venta.cancelled_at,
    cancelReason: venta.cancel_reason,
    product: null,
    canRespond: false,
    canConfirm: false,
    canReject: pendiente,
    confirmBy: venta.created_at ? confirmarAntesDe(venta.created_at) : undefined,
  });
}
