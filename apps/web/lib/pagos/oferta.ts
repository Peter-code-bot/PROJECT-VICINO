import type { ChatOperation } from "@/lib/chat/operations";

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
    op.status === "pending_confirmation" &&
    op.kind === "product" &&
    userId !== "" &&
    op.buyerId === userId &&
    op.sellerConfirmed &&
    !op.buyerConfirmed
  );
}

/** Avisos del chat que escribe la base al apartar y al cobrar (B6). */
export function esAvisoDePago(t: string): t is "pago_apartado" | "pago_cobrado" {
  return t === "pago_apartado" || t === "pago_cobrado";
}
