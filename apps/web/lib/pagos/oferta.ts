import type { ChatOperation } from "@/lib/chat/operations";

/**
 * Como llama el chat (get_chat_operations) a una venta que en la base esta
 * pendiente de confirmar: `accepted` si nacio de la solicitud de compra que el
 * vendedor acepto, `pending_confirmation` si la escribio a mano.
 */
const VENTA_PENDIENTE: ReadonlySet<ChatOperation["status"]> = new Set(["accepted", "pending_confirmation"]);

/**
 * Si vale la pena preguntarle a la base (pagos_puede_ofrecer) por esta venta.
 * Es el filtro barato del lado de la web, con lo que la operacion del chat ya
 * trae: solo el comprador, solo una venta de producto pendiente que el
 * vendedor ya confirmo y el comprador aun no (B2: una venta que inicio el
 * comprador nace confirmada por el y no es elegible). La base decide el resto
 * (piloto, cuenta, categoria, entrega, monto).
 */
export function ventaCandidata(op: ChatOperation, userId: string): boolean {
  return (
    op.saleId !== null &&
    VENTA_PENDIENTE.has(op.status) &&
    op.kind === "product" &&
    userId !== "" &&
    op.buyerId === userId &&
    op.sellerConfirmed &&
    !op.buyerConfirmed
  );
}

/**
 * Avisos del chat que escribe la base cuando el pago de una venta cambia (B6).
 * Basta el prefijo: `message_type` solo lo pone la base, el cliente no tiene ese
 * GRANT, y asi un aviso nuevo no sale como mensaje de la otra persona.
 */
export function esAvisoDePago(tipo: string): boolean {
  return tipo.startsWith("pago_");
}
