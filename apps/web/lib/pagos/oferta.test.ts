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
  for (const status of ["requested", "accepted", "completed", "rejected", "cancelled", "expired", "legacy"] as const) {
    assert.equal(ventaCandidata(operacion({ status }), COMPRADOR), false, status);
  }
  // B2: la que inicio el comprador nace confirmada por el; tampoco sin la del vendedor.
  assert.equal(ventaCandidata(operacion({ buyerConfirmed: true, initiatedBy: COMPRADOR }), COMPRADOR), false);
  assert.equal(ventaCandidata(operacion({ sellerConfirmed: false }), COMPRADOR), false);
});

test("oferta: avisos de pago del chat", () => {
  assert.equal(esAvisoDePago("pago_apartado"), true);
  assert.equal(esAvisoDePago("pago_cobrado"), true);
  for (const otro of ["user_text", "purchase_intent", "sale_confirmed", "sale_proposed", "", "pago"]) {
    assert.equal(esAvisoDePago(otro), false, otro);
  }
});
