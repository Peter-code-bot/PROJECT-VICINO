/** Lo que dice la tarjeta de una venta de lo último que se tocó en ella, y cómo se ve. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MENSAJE_OTRA_VERSION } from "../sin-lanzar";
import { cargarReal } from "../pruebas/cargar-real";
import { avisoDelIntento, RESPUESTA_GUARDADA, trasLeer, type Intento, type Intentos } from "./intento-de-respuesta";
import type { ChatOperation } from "./operations";

const VENTA = "00000000-0000-4000-8000-000000000001";

function operacion(extra: Partial<ChatOperation> = {}): ChatOperation {
  return {
    id: VENTA, intentMessageId: null, saleId: VENTA, status: "accepted", source: "purchase",
    productId: null, title: "Taza", kind: "product", price: 100, quantity: 1, notes: null,
    buyerId: "00000000-0000-4000-8000-00000000000b", sellerId: "00000000-0000-4000-8000-00000000000c",
    initiatedBy: "00000000-0000-4000-8000-00000000000c", buyerConfirmed: false, sellerConfirmed: true,
    createdAt: "2026-12-22T15:00:00.000Z", completedAt: null, cancelledAt: null, cancelReason: null, product: null,
    canRespond: false, canConfirm: false, canReject: false, ...extra,
  };
}

test("al leer la venta se sabe si la respuesta quedó: si se sigue ofreciendo, no aparece; si ya no, no hay nada que decir", () => {
  for (const [accion, seOfrece] of [["accept", "canRespond"], ["confirm", "canConfirm"], ["reject", "canReject"]] as const) {
    const cortado: Intentos = { [VENTA]: { paso: "sin_respuesta", accion } };
    const sigue = trasLeer(cortado, () => operacion({ [seOfrece]: true }));
    assert.deepEqual(sigue[VENTA], { paso: "sin_respuesta", accion, comprobado: true });
    assert.deepEqual(trasLeer(cortado, () => operacion()), {}, `${accion}: ya no se ofrece`);
    assert.deepEqual(trasLeer(cortado, () => undefined), {}, `${accion}: ya no se ve`);
  }
});

test("lo guardado se quita al leer la venta; lo que contestó el servidor se queda hasta que la venta termine", () => {
  const negado: Intento = { paso: "negado", texto: "Ya no se puede." };
  const quedan = trasLeer({ guardada: { paso: "guardado" }, negada: negado, vacia: undefined }, () => operacion({ canConfirm: true }));
  assert.deepEqual(quedan, { negada: negado });

  assert.equal(avisoDelIntento(negado, operacion(), true), "Ya no se puede.");
  assert.equal(avisoDelIntento(negado, operacion({ status: "completed" }), true), undefined);
  assert.equal(avisoDelIntento({ ...negado, explicaElCierre: true }, operacion({ status: "completed" }), true), "Ya no se puede.");
});

test("«puedes repetirla» solo se dice con los botones encendidos", () => {
  const cortado: Intento = { paso: "sin_respuesta", accion: "confirm" };
  for (const alDia of [true, false]) assert.match(avisoDelIntento(cortado, operacion(), alDia) ?? "", /^No sabemos si tu respuesta llegó\./);
  const comprobado: Intento = { ...cortado, comprobado: true };
  assert.match(avisoDelIntento(comprobado, operacion(), true) ?? "", /Puedes repetirla/);
  assert.match(avisoDelIntento(comprobado, operacion(), false) ?? "", /Podrás repetirla cuando vuelva la señal/);
  assert.equal(avisoDelIntento(undefined, operacion(), true), undefined);
});

test("en la tarjeta, una respuesta guardada no se ve como error, y si la página es de otra versión sale con qué actualizarla", async () => {
  const { ChatOperationCard } = await cargarReal<typeof import("../../app/(marketplace)/chat/[id]/chat-operation-card")>("app/(marketplace)/chat/[id]/chat-operation-card.tsx");
  const pintar = (error: string, busy = false) => renderToStaticMarkup(createElement(ChatOperationCard, {
    operation: operacion(), currentUserId: operacion().buyerId, expanded: false, onToggle: () => {}, busy, disabled: true, error, onAction: async () => true,
  }));
  const guardada = pintar(RESPUESTA_GUARDADA);
  assert.match(guardada, new RegExp(`<p role="status"[^>]*>${RESPUESTA_GUARDADA}</p>`));
  assert.doesNotMatch(guardada, /role="alert"|text-danger|>Actualizar</);
  assert.match(pintar("No se pudo."), /<p role="alert"[^>]*text-danger[^>]*>No se pudo\.<\/p>/);
  assert.match(pintar(MENSAJE_OTRA_VERSION), />Actualizar<\/button>/);
  assert.doesNotMatch(pintar("No se pudo.", true), /Guardando respuesta/, "ya hay algo más cierto que decir");
});
