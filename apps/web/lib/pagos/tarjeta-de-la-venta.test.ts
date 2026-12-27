/**
 * La tarjeta de la venta en el chat cuando la venta se cobra con Pago al recibir: que dice al terminar y
 * que botones quedan, tambien en el historial, donde no se ve la tarjeta del pago.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SESION_CERRADA } from "../auth/aviso-de-cierre";
import type { ChatOperation } from "../chat/operations";
import { buscarElementos, buscarPorProp, cargarReal } from "../pruebas/cargar-real";
import { pintorDeCliente, textoDe } from "../pruebas/pintar-cliente";

type Tarjeta = typeof import("../../app/(marketplace)/chat/[id]/chat-operation-card");
type Historial = typeof import("../../app/(marketplace)/chat/[id]/chat-sales-history-drawer");
type Hook = typeof import("../../hooks/use-chat-operations");
type Estado = ChatOperation["status"];

const COMPRADOR = "00000000-0000-4000-8000-00000000000b";
const VENDEDOR = "00000000-0000-4000-8000-00000000000c";
const VENTA = "00000000-0000-4000-8000-000000000002";
const ERROR = "No se pudo: la venta ya cambió.";
const enlace = { default: (p: { href: string; children: ReactNode }) => createElement("a", { href: p.href }, p.children) };
const nada = () => {};
/** De $100 se devolvieron $25. */
const EN_PARTE = { devuelto: 2_500, queda: 7_500 };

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

/** Un intento que la base rechaza cuando la venta ya esta `alFallar`; si luego cambia a `despues`, el chat la vuelve a leer. */
async function fallar(accion: "confirm" | "reject", alFallar: Estado, despues: Estado = alFallar): Promise<string> {
  let status: Estado = "accepted";
  const rechazar = async () => {
    status = alFallar;
    return { error: ERROR };
  };
  const pintor = pintorDeCliente();
  const efectos: Array<() => unknown> = [];
  const { useChatOperations } = await cargarReal<Hook>("hooks/use-chat-operations.ts", {
    stubs: {
      react: { ...pintor.react, useCallback: (fn: unknown) => fn, useEffect: (efecto: () => unknown) => void efectos.push(efecto) },
      "@/lib/chat/leer-operaciones": { leerOperaciones: async () => ({ items: [operacion({ status })], nextCursor: null }) },
      "@/lib/chat/responder-operacion": { responderOperacion: rechazar },
    },
    globales: { window: { addEventListener: nada, removeEventListener: nada } },
  });
  const pantalla = pintor.montar(() => useChatOperations("c1", []), undefined);
  const chat = () => pantalla.arbol() as ReturnType<Hook["useChatOperations"]>;
  chat();
  for (const efecto of efectos) efecto();
  await chat().refresh();
  const [abierta] = chat().operations;
  assert.ok(abierta, "la venta no llego al chat");
  await chat().mutate(abierta, accion);
  if (despues !== alFallar) {
    status = despues;
    await chat().refresh();
  }
  const [venta] = chat().operations;
  assert.equal(venta?.status, despues);
  return leer(venta as ChatOperation, { error: chat().errorFor(venta as ChatOperation) });
}

test("si la venta termino al reves de lo que la persona pidio, se queda el error que lo explica", async () => {
  assert.match(await fallar("reject", "accepted"), /ya cambió/, "la venta sigue abierta");
  assert.match(await fallar("reject", "completed"), /Venta completada.*ya cambió/, "quiso cancelarla y la otra parte la confirmo");
  assert.match(await fallar("confirm", "cancelled"), /Venta cancelada.*ya cambió/, "quiso confirmarla y la otra parte la cancelo");
});

test("si termino como la persona pidio, o termino despues, el error de su intento se quita", async () => {
  assert.doesNotMatch(await fallar("reject", "cancelled"), /ya cambió/, "la cancelo la otra parte");
  assert.doesNotMatch(await fallar("confirm", "completed"), /ya cambió/, "ya estaba confirmada");
  // Quiso cancelar por el camino de siempre una venta con pago, y luego la cerro con el codigo de entrega.
  assert.doesNotMatch(await fallar("reject", "accepted", "completed"), /ya cambió/);
});

/** Toca el boton de confirmar que ve `quien`: que se pidio, que se pregunta y si el boton iba relleno de verde. */
async function tocarConfirmar(boton: string, mas: Partial<Parameters<Tarjeta["ChatOperationCard"]>[0]> = {}) {
  const pintor = pintorDeCliente();
  const { ChatOperationCard } = await cargarReal<Tarjeta>("app/(marketplace)/chat/[id]/chat-operation-card.tsx", {
    stubs: { react: { ...pintor.react, useId: () => "detalle" }, "@/components/cuentas/confirmacion-cuenta": { ConfirmacionCuenta: () => null } },
  });
  const hechas: string[] = [];
  const lleva: Parameters<Tarjeta["ChatOperationCard"]>[0] = {
    operation: operacion(), currentUserId: COMPRADOR, expanded: false, onToggle: nada, busy: false,
    onAction: async (accion) => { hechas.push(accion); return true; }, ...mas,
  };
  const tarjeta = pintor.montar(ChatOperationCard, lleva);
  const clases = buscarElementos(tarjeta.arbol(), "button").find((b) => textoDe(b) === boton)?.props?.className;
  await tarjeta.tocar(boton);
  return {
    hechas,
    relleno: String(clases).split(" ").includes("bg-brand"),
    /** Se deja de saber en qué quedó la venta, o se vuelve a saber. */
    comprobada: (si: boolean) => { lleva.disabled = !si; tarjeta.arbol(); },
    pregunta: () => buscarPorProp(tarjeta.arbol(), "open", true)[0] as undefined | {
      titulo: string; descripcion: string; confirmar: string; onConfirmar: () => void; onClose: () => void;
    },
  };
}

test("sin pago con tarjeta, confirmar la recepción es un toque, como siempre", async () => {
  for (const mas of [{}, { ofrecePago: false }]) {
    const { hechas, relleno, pregunta } = await tocarConfirmar("Confirmar recepción", mas);
    assert.deepEqual(hechas, ["confirm"]);
    assert.equal(relleno, true);
    assert.equal(pregunta(), undefined);
  }
});

test("si la venta se puede pagar con tarjeta, confirmar la recepción va sin relleno y pregunta antes", async () => {
  // La que nació de una solicitud, y la que se volvió a pedir después de vencer.
  for (const operation of [operacion(), operacion({ status: "pending_confirmation", source: "manual", intentMessageId: null })]) {
    const { hechas, relleno, pregunta } = await tocarConfirmar("Confirmar recepción", { operation, ofrecePago: true });
    assert.equal(relleno, false, "el verde es para pagar");
    assert.deepEqual(hechas, [], "el primer toque no cierra nada");
    assert.match(pregunta()?.titulo ?? "", /recibiste/);
    assert.match(pregunta()?.descripcion ?? "", /tarjeta/);
    pregunta()?.onClose();
    assert.equal(pregunta(), undefined);
    assert.deepEqual(hechas, [], "echarse para atrás tampoco");
  }

  const otra = await tocarConfirmar("Confirmar recepción", { ofrecePago: true });
  otra.pregunta()?.onConfirmar();
  assert.deepEqual(otra.hechas, ["confirm"], "una sola vez");
  assert.equal(otra.pregunta(), undefined);
});

test("si se deja de saber en qué quedó la venta, la pregunta se cierra, y no se abre sola al volver la señal", async () => {
  for (const [boton, titulo] of [["Confirmar recepción", /recibiste/], ["Rechazar venta", /Rechazar/]] as const) {
    const { hechas, pregunta, comprobada } = await tocarConfirmar(boton, { ofrecePago: true });
    assert.match(pregunta()?.titulo ?? "", titulo);
    comprobada(false);
    assert.equal(pregunta(), undefined, boton);
    comprobada(true);
    assert.equal(pregunta(), undefined, boton);
    assert.deepEqual(hechas, []);
  }
});

test("mientras no se sabe si se puede pagar con tarjeta, también pregunta", async () => {
  const { hechas, relleno, pregunta } = await tocarConfirmar("Confirmar recepción", { ofrecePago: null });
  assert.deepEqual(hechas, []);
  assert.match(pregunta()?.titulo ?? "", /recibiste/);
  assert.doesNotMatch(pregunta()?.descripcion ?? "", /tarjeta/, "sin prometer un pago que quizá no hay");
  assert.equal(relleno, true, "sin cambiar de aspecto hasta saberlo");
});

test("a quien vende no se le pregunta por el pago con tarjeta", async () => {
  const { hechas, pregunta } = await tocarConfirmar("Confirmar venta", { currentUserId: VENDEDOR, ofrecePago: true });
  assert.deepEqual(hechas, ["confirm"]);
  assert.equal(pregunta(), undefined);
});

test("el historial no ofrece confirmar ni cancelar una venta que ya tiene pago con tarjeta, y sabe cuál se puede pagar así", async () => {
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
    ofrecePago: (op: ChatOperation) => (op.saleId === VENTA ? false : null),
    reembolso: (op: ChatOperation) => (op.saleId === VENTA ? EN_PARTE : null),
  });
  const tarjeta = (op: ChatOperation) => buscarPorProp(arbol, "operation", op)[0];
  assert.deepEqual([tarjeta(conPago)?.accionesDeVentaOcultas, tarjeta(conPago)?.ofrecePago], [true, false]);
  assert.deepEqual([tarjeta(sinPago)?.accionesDeVentaOcultas, tarjeta(sinPago)?.ofrecePago], [false, null]);
  assert.deepEqual([tarjeta(conPago)?.reembolso, tarjeta(sinPago)?.reembolso], [EN_PARTE, null]);
});

test("una venta devuelta entera no se queda en «completada», y de una devuelta en parte se dice cuánto", async () => {
  const hecha = operacion({ status: "completed" });
  const entera = await leer(hecha, { reembolso: { devuelto: 10_000, queda: 0 } });
  assert.match(entera, /Venta reembolsada/);
  assert.doesNotMatch(entera, /Venta completada|Se reembolsaron/);
  assert.match(await leer(hecha, { reembolso: EN_PARTE }), /Venta completada.*Se reembolsaron \$25\./);
  assert.doesNotMatch(await leer(hecha, { reembolso: EN_PARTE, pago: "tarjeta" }), /Se reembolsaron/, "en la conversación lo dice la tarjeta de su pago");
  assert.doesNotMatch(await leer(hecha), /[Rr]eembols/);
});

test("en el historial del chat, una venta devuelta entera va con las cerradas y no con las completadas", async () => {
  const pintor = pintorDeCliente();
  const { ChatSalesHistoryDrawer } = await cargarReal<Historial>("app/(marketplace)/chat/[id]/chat-sales-history-drawer.tsx", {
    stubs: { react: pintor.react },
    aislarEntrada: { reales: [] },
  });
  const devuelto: Record<string, typeof EN_PARTE> = { entera: { devuelto: 10_000, queda: 0 }, "en parte": EN_PARTE };
  const history = ["entera", "en parte", "sin devolver", "cancelada"].map((id) => operacion({ id, status: id === "cancelada" ? "cancelled" : "completed" }));
  const model = {
    history, ready: true, error: null, nextCursor: null, isPending: () => false, errorFor: () => undefined,
  } as unknown as Parameters<Historial["ChatSalesHistoryDrawer"]>[0]["model"];
  const cajon = pintor.montar(ChatSalesHistoryDrawer, {
    open: true, onClose: nada, currentUserId: COMPRADOR, model, stateKey: "k", expanded: new Set<string>(), onToggle: nada,
    onBeforeProduct: nada, onRestoreFocus: nada, reembolso: (op: ChatOperation) => devuelto[op.id] ?? null,
  });
  const salen = async (filtro: string) => {
    await cajon.tocar(filtro);
    return history.filter((op) => buscarPorProp(cajon.arbol(), "operation", op).length > 0).map(({ id }) => id);
  };
  assert.deepEqual(await salen("Completadas"), ["en parte", "sin devolver"]);
  assert.deepEqual(await salen("Rechazadas y cerradas"), ["entera", "cancelada"]);
  assert.equal((await salen("Todas")).length, 4);
});

test("si el historial no se pudo leer ofrece reintentar, y con la sesión cerrada, entrar", async () => {
  const tocados: string[] = [];
  const { ChatSalesHistoryDrawer } = await cargarReal<Historial>("app/(marketplace)/chat/[id]/chat-sales-history-drawer.tsx", {
    stubs: {
      react: { useState: (crear: () => unknown) => [crear(), nada], useRef: (current: unknown) => ({ current }) },
      "@/lib/auth/sesion-cerrada": { irAEntrar: () => tocados.push("Entrar") },
    },
    aislarEntrada: { reales: ["@/lib/auth/aviso-de-cierre"] },
  });
  for (const [error, boton] of [["No se pudo conectar.", "Reintentar"], [SESION_CERRADA, "Entrar"]] as const) {
    const model = {
      history: [], ready: false, error, nextCursor: null, loadingMore: false, actualizar: () => tocados.push("Reintentar"),
    } as unknown as Parameters<Historial["ChatSalesHistoryDrawer"]>[0]["model"];
    const [aviso] = buscarPorProp(ChatSalesHistoryDrawer({
      open: true, onClose: nada, currentUserId: COMPRADOR, model, stateKey: "k", expanded: new Set(), onToggle: nada,
      onBeforeProduct: nada, onRestoreFocus: nada,
    }), "role", "alert");
    assert.equal(textoDe(aviso?.children), error + boton);
    (buscarElementos(aviso?.children, "button")[0]?.props?.onClick as () => void)();
  }
  assert.deepEqual(tocados, ["Reintentar", "Entrar"]);
});

test("sin sus botones y sin la tarjeta del pago a la vista, dice donde seguir", async () => {
  const texto = await leer(operacion(), { accionesDeVentaOcultas: true });
  assert.doesNotMatch(texto, /Confirmar recepción|Rechazar venta/);
  assert.match(texto, /Se paga con tarjeta: sigue el pago en la conversación/);
  // En la conversacion la tarjeta del pago ya lo explica.
  assert.doesNotMatch(await leer(operacion(), { accionesDeVentaOcultas: true, pago: "tarjeta" }), /sigue el pago/);
  assert.doesNotMatch(await leer(operacion({ status: "completed" }), { accionesDeVentaOcultas: true }), /sigue el pago/);
});
