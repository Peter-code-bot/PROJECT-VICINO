import assert from "node:assert/strict";
import test from "node:test";
import type { ChatOperation } from "@/lib/chat/operations";
import { esAvisoDePago, ventaCandidata } from "./oferta";

const COMPRADOR = "00000000-0000-4000-8000-00000000000b";
const VENDEDOR = "00000000-0000-4000-8000-00000000000c";

function operacion(extra: Partial<ChatOperation> = {}): ChatOperation {
  return {
    id: "00000000-0000-4000-8000-000000000010",
    intentMessageId: null,
    saleId: "00000000-0000-4000-8000-000000000002",
    status: "pending_confirmation",
    source: "purchase",
    productId: "00000000-0000-4000-8000-000000000003",
    title: "Producto sintetico",
    kind: "product",
    price: 150,
    quantity: 1,
    notes: null,
    buyerId: COMPRADOR,
    sellerId: VENDEDOR,
    initiatedBy: VENDEDOR,
    buyerConfirmed: false,
    sellerConfirmed: true,
    createdAt: "2026-12-10T12:00:00.000Z",
    completedAt: null,
    cancelledAt: null,
    cancelReason: null,
    product: null,
    canRespond: false,
    canConfirm: true,
    canReject: true,
    ...extra,
  };
}

test("oferta: venta candidata solo para el comprador de una venta de producto pendiente", () => {
  assert.equal(ventaCandidata(operacion(), COMPRADOR), true);
  assert.equal(ventaCandidata(operacion(), VENDEDOR), false, "el vendedor no paga");
  assert.equal(ventaCandidata(operacion(), ""), false, "sin sesion");
  assert.equal(ventaCandidata(operacion({ saleId: null }), COMPRADOR), false, "solicitud sin venta");
  assert.equal(ventaCandidata(operacion({ kind: "service" }), COMPRADOR), false, "servicio");
  // La compra que pidio el comprador y acepto el vendedor: en la base esta pendiente y el chat la llama `accepted`.
  assert.equal(ventaCandidata(operacion({ status: "accepted", intentMessageId: "00000000-0000-4000-8000-000000000011" }), COMPRADOR), true);
  for (const status of ["requested", "completed", "rejected", "cancelled", "expired", "legacy"] as const) {
    assert.equal(ventaCandidata(operacion({ status }), COMPRADOR), false, status);
  }
  // B2: la que inicio el comprador nace confirmada por el; tampoco sin la del vendedor.
  assert.equal(ventaCandidata(operacion({ buyerConfirmed: true, initiatedBy: COMPRADOR }), COMPRADOR), false);
  assert.equal(ventaCandidata(operacion({ sellerConfirmed: false }), COMPRADOR), false);
});

test("oferta: avisos de pago del chat", () => {
  // Los dos de siempre y los que la base agregue despues: un tipo nuevo no debe salir como mensaje de la otra persona.
  for (const aviso of ["pago_apartado", "pago_cobrado", "pago_cancelado"]) assert.equal(esAvisoDePago(aviso), true, aviso);
  for (const otro of ["user_text", "purchase_intent", "sale_confirmed", "sale_proposed", "", "pago", "pagos", "no_pago_x"]) {
    assert.equal(esAvisoDePago(otro), false, otro);
  }
});
