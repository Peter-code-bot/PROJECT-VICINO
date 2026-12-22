/**
 * La tarjeta de la venta en el chat cuando la venta se cobra con Pago al recibir: que dice al terminar y
 * que botones quedan, tambien en el historial, donde no se ve la tarjeta del pago.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ChatOperation } from "../chat/operations";
import { buscarPorProp, cargarReal } from "../pruebas/cargar-real";

type Tarjeta = typeof import("../../app/(marketplace)/chat/[id]/chat-operation-card");
type Historial = typeof import("../../app/(marketplace)/chat/[id]/chat-sales-history-drawer");

const COMPRADOR = "00000000-0000-4000-8000-00000000000b";
const VENDEDOR = "00000000-0000-4000-8000-00000000000c";
const VENTA = "00000000-0000-4000-8000-000000000002";
const ERROR = "Cancela desde la tarjeta del pago.";
const enlace = { default: (p: { href: string; children: ReactNode }) => createElement("a", { href: p.href }, p.children) };
const nada = () => {};

function operacion(extra: Partial<ChatOperation> = {}): ChatOperation {
  return {
    id: VENTA, intentMessageId: "00000000-0000-4000-8000-000000000001", saleId: VENTA, status: "accepted", source: "purchase",
    productId: null, title: "Taza", kind: "product", price: 100, quantity: 1, notes: null,
    buyerId: COMPRADOR, sellerId: VENDEDOR, initiatedBy: VENDEDOR, buyerConfirmed: false, sellerConfirmed: true,
    createdAt: "2026-12-22T15:00:00.000Z", completedAt: null, cancelledAt: null, cancelReason: null, product: null,
    canRespond: false, canConfirm: true, canReject: true, ...extra,
  };
}

async function leer(op: ChatOperation, mas: Partial<Parameters<Tarjeta["ChatOperationCard"]>[0]> = {}): Promise<string> {
  const { ChatOperationCard } = await cargarReal<Tarjeta>("app/(marketplace)/chat/[id]/chat-operation-card.tsx", { stubs: { "next/link": enlace } });
  const html = renderToStaticMarkup(createElement(ChatOperationCard, {
    operation: op, currentUserId: COMPRADOR, expanded: true, onToggle: nada, busy: false, onAction: async () => true, ...mas,
  }));
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
}

test("una venta que se cerro porque su pago se cancelo no dice que la rechazaron ni enseña el motivo interno", async () => {
  // Sin quien la cancelo, la base la cuenta como rechazada; con el, como cancelada.
  for (const status of ["rejected", "cancelled"] as const) {
    const texto = await leer(operacion({ status, cancelledAt: "2026-12-22T16:00:00.000Z", cancelReason: "pago_al_recibir" }));
    assert.match(texto, /Venta cancelada/, status);
    assert.doesNotMatch(texto, /rechazada|pago_al_recibir|Motivo/, status);
  }
});

test("un rechazo de verdad se sigue leyendo como rechazo, con su motivo", async () => {
  const texto = await leer(operacion({ status: "rejected", cancelReason: "Ya la vendí" }));
  assert.match(texto, /Venta rechazada/);
  assert.match(texto, /Motivo: Ya la vendí/);
});

test("el error de un intento anterior se quita cuando la venta termina", async () => {
  assert.match(await leer(operacion(), { error: ERROR }), /Cancela desde la tarjeta del pago/);
  assert.doesNotMatch(await leer(operacion({ status: "completed" }), { error: ERROR }), /Cancela desde la tarjeta del pago/);
});

test("el historial no ofrece confirmar ni cancelar una venta que ya tiene pago con tarjeta", async () => {
  const conPago = operacion();
  const sinPago = operacion({ id: "00000000-0000-4000-8000-000000000009", saleId: "00000000-0000-4000-8000-000000000009" });
  const { ChatSalesHistoryDrawer } = await cargarReal<Historial>("app/(marketplace)/chat/[id]/chat-sales-history-drawer.tsx", {
    stubs: { react: { useState: (crear: () => unknown) => [crear(), nada], useRef: (current: unknown) => ({ current }) } },
    aislarEntrada: { reales: [] },
  });
  const model = {
    history: [conPago, sinPago], ready: true, error: null, nextCursor: null, loadingMore: false,
    isPending: () => false, errorFor: () => undefined, mutate: async () => true, refresh: async () => true, loadMore: async () => {},
  } as unknown as Parameters<Historial["ChatSalesHistoryDrawer"]>[0]["model"];
  const arbol = ChatSalesHistoryDrawer({
    open: true, onClose: nada, currentUserId: COMPRADOR, model, stateKey: "k", expanded: new Set(), onToggle: nada,
    onBeforeProduct: nada, onRestoreFocus: nada, tienePago: (op: ChatOperation) => op.saleId === VENTA,
  });
  const ocultas = (op: ChatOperation) => buscarPorProp(arbol, "operation", op)[0]?.accionesDeVentaOcultas;
  assert.equal(ocultas(conPago), true);
  assert.equal(ocultas(sinPago), false);
});

test("sin sus botones y sin la tarjeta del pago a la vista, dice donde seguir", async () => {
  const texto = await leer(operacion(), { accionesDeVentaOcultas: true });
  assert.doesNotMatch(texto, /Confirmar recepción|Rechazar venta/);
  assert.match(texto, /Se paga con tarjeta: sigue el pago en la conversación/);
  // En la conversacion la tarjeta del pago ya lo explica.
  assert.doesNotMatch(await leer(operacion(), { accionesDeVentaOcultas: true, pago: "tarjeta" }), /sigue el pago/);
  assert.doesNotMatch(await leer(operacion({ status: "completed" }), { accionesDeVentaOcultas: true }), /sigue el pago/);
});
