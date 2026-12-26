/**
 * La tarjeta de una venta que falta confirmar, en los archivos reales: antes de cerrarla pregunta y dice lo que
 * cuesta, y mientras tanto dice hasta cuándo hay para confirmarla.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AuthRetryableFetchError } from "@supabase/supabase-js";
import { TRUST_POINTS } from "@vicino/shared";
import { SESION_CERRADA } from "../auth/aviso-de-cierre";
import { buscarPorProp, cargarReal, sentryEspia, WEB } from "../pruebas/cargar-real";
import { pintorDeCliente } from "../pruebas/pintar-cliente";
import { crearSupabaseFalso, type Fila, type RespuestaFalsa } from "../pruebas/supabase-falso";
import type { ChatOperation } from "./operations";
import { HORAS_PARA_CONFIRMAR } from "./plazo-de-confirmacion";

const COMPRA = "00000000-0000-4000-8000-00000000000a";
const VENDE = "00000000-0000-4000-8000-00000000000b";
const CHAT = "00000000-0000-4000-8000-00000000000c";
const VENTA = "00000000-0000-4000-8000-00000000000d";
const SOLICITUD = "00000000-0000-4000-8000-00000000000e";
const FALLO: RespuestaFalsa = { status: 500, body: { code: "XX000", message: "fallo de prueba" } };

type Tarjeta = typeof import("../../app/(marketplace)/chat/[id]/chat-operation-card");
const nada = () => {};

function operacion(extra: Partial<ChatOperation> = {}): ChatOperation {
  return {
    id: VENTA, intentMessageId: SOLICITUD, saleId: VENTA, status: "accepted", source: "purchase",
    productId: null, title: "Taza", kind: "product", price: 100, quantity: 1, notes: null,
    buyerId: COMPRA, sellerId: VENDE, initiatedBy: VENDE, buyerConfirmed: false, sellerConfirmed: true,
    createdAt: "2026-12-01T15:00:00.000Z", completedAt: null, cancelledAt: null, cancelReason: null, product: null,
    canRespond: false, canConfirm: false, canReject: true, ...extra,
  };
}

/** Toca `boton` en la tarjeta que ve `quien`, y da la pregunta que sale. */
async function tocarCerrar(quien: string, boton: string, op: ChatOperation) {
  const pintor = pintorDeCliente();
  const { ChatOperationCard } = await cargarReal<Tarjeta>("app/(marketplace)/chat/[id]/chat-operation-card.tsx", {
    stubs: { react: { ...pintor.react, useId: () => "detalle" }, "@/components/cuentas/confirmacion-cuenta": { ConfirmacionCuenta: () => null } },
  });
  const hechas: string[] = [];
  const tarjeta = pintor.montar(ChatOperationCard, {
    operation: op, currentUserId: quien, expanded: false, onToggle: nada, busy: false,
    onAction: async (accion) => { hechas.push(accion); return true; },
  });
  const pregunta = () => buscarPorProp(tarjeta.arbol(), "open", true)[0] as undefined | {
    titulo: string; descripcion: string; confirmar: string; onConfirmar: () => void; onClose: () => void;
  };
  assert.equal(pregunta(), undefined, "sin tocar nada no pregunta");
  await tarjeta.tocar(boton);
  return { hechas, pregunta };
}

test("rechazar o cancelar una venta pregunta antes, y dice qué pasa y cuántos puntos resta", async () => {
  for (const [quien, boton, titulo, avisa, resta] of [
    [VENDE, "Cancelar confirmación", "¿Cancelar la venta?", /avisa.* al comprador/, /Cancelar resta 5 puntos de confianza/],
    [COMPRA, "Rechazar venta", "¿Rechazar la venta?", /avisa.* al vendedor/, /Rechazar resta 3 puntos de confianza/],
  ] as const) {
    const { hechas, pregunta } = await tocarCerrar(quien, boton, operacion());
    assert.deepEqual(hechas, [], "el primer toque no cierra nada");
    assert.equal(pregunta()?.titulo, titulo);
    assert.match(pregunta()?.descripcion ?? "", avisa);
    assert.match(pregunta()?.descripcion ?? "", resta);

    pregunta()?.onClose();
    assert.equal(pregunta(), undefined);
    assert.deepEqual(hechas, [], "echarse para atrás no cierra nada");
  }
});

test("al confirmar la pregunta se cierra la venta, una vez", async () => {
  const { hechas, pregunta } = await tocarCerrar(COMPRA, "Rechazar venta", operacion());
  assert.deepEqual(hechas, []);
  assert.equal(pregunta()?.confirmar, "Sí, rechazar");
  pregunta()?.onConfirmar();
  assert.deepEqual(hechas, ["reject"]);
  assert.equal(pregunta(), undefined);
});

test("rechazar una solicitud de compra no habla de puntos: no los quita", async () => {
  const solicitud = operacion({ id: SOLICITUD, saleId: null, status: "requested", initiatedBy: COMPRA, sellerConfirmed: false });
  const { hechas, pregunta } = await tocarCerrar(VENDE, "Rechazar venta", solicitud);
  assert.deepEqual(hechas, []);
  assert.match(pregunta()?.descripcion ?? "", /avisa.* al comprador/);
  assert.doesNotMatch(pregunta()?.descripcion ?? "", /puntos/);
});

/** El cuerpo de la función tal como lo deja la última migración que la define. */
function vigente(funcion: string): string {
  const carpeta = path.resolve(WEB, "../../supabase/migrations");
  const define = new RegExp(`CREATE(?: OR REPLACE)? FUNCTION (?:public\\.)?${funcion}\\(\\)[\\s\\S]*?AS (\\$\\w*\\$)([\\s\\S]*?)\\1`, "gi");
  const cuerpos = readdirSync(carpeta).filter((archivo) => archivo.endsWith(".sql")).sort()
    .flatMap((archivo) => [...readFileSync(path.join(carpeta, archivo), "utf8").matchAll(define)].map((definicion) => definicion[2]!));
  assert.ok(cuerpos.length > 0, `ninguna migracion define ${funcion}`);
  return cuerpos.at(-1)!;
}

test("los puntos que dice la pregunta son los que resta la base", () => {
  const puntos = vigente("handle_sale_cancellation");
  const resta = (lado: string) => Number(new RegExp(`trust_points - (\\d+)\\) WHERE id = NEW\\.${lado}_id`).exec(puntos)?.[1]);
  assert.deepEqual([resta("seller"), resta("buyer")], [-TRUST_POINTS.cancelSaleSeller, -TRUST_POINTS.cancelSaleBuyer]);
});

test("el plazo que dice la tarjeta es con el que la base cierra la venta, y el que dicen sus avisos", () => {
  assert.match(vigente("expire_stale_confirmations"), new RegExp(`created_at < NOW\\(\\) - INTERVAL '${HORAS_PARA_CONFIRMAR} hours'`));
  assert.match(vigente("avisar_ventas_por_confirmar"), new RegExp(`created_at \\+ interval '${HORAS_PARA_CONFIRMAR} hours'`));
});

const texto = async (op: ChatOperation, quien: string, ahora: string) => {
  const { ChatOperationCard } = await cargarReal<Tarjeta>("app/(marketplace)/chat/[id]/chat-operation-card.tsx", {
    globales: { Date: class extends Date { static now() { return Date.parse(ahora); } } },
  });
  const html = renderToStaticMarkup(createElement(ChatOperationCard, {
    operation: op, currentUserId: quien, expanded: false, onToggle: nada, busy: false, onAction: async () => true,
  }));
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
};

test("la tarjeta dice hasta cuándo hay para confirmar, en hora de Puebla", async () => {
  const op = operacion({ confirmBy: "2026-12-26T02:30:00.000Z" });
  const antes = "2026-12-24T18:00:00.000Z";
  assert.match(await texto(op, VENDE, antes), /Esperando al comprador\. Tiene hasta el 25\/12 a las 8:30 PM para confirmar\./);
  assert.match(await texto({ ...op, canConfirm: true }, COMPRA, antes), /Confirma tras recibir y revisar lo acordado\. Tienes hasta el 25\/12 a las 8:30 PM\./);
  // La base la cierra unas horas después de vencida: mientras tanto no promete un plazo que ya pasó.
  for (const quien of [VENDE, COMPRA]) {
    const vencida = await texto({ ...op, canConfirm: quien === COMPRA }, quien, "2026-12-26T02:30:00.000Z");
    assert.match(vencida, /El plazo para confirmar terminó el 25\/12 a las 8:30 PM\./);
    assert.doesNotMatch(vencida, /Tienes? hasta/);
  }
  // Una venta con Pago al recibir no vence así.
  assert.doesNotMatch(await texto(operacion(), VENDE, antes), /hasta el|plazo/);
});

test("el plazo corre desde que se propuso la venta, no desde que se pidió la compra", async () => {
  const leer = async (ventas: Fila[] | RespuestaFalsa) => {
    const items = [operacion(), operacion({ id: SOLICITUD, saleId: null, status: "requested" })];
    const base = crearSupabaseFalso({
      usuario: { id: COMPRA },
      rpc: { get_chat_operations: () => ({ status: 200, body: { items, nextCursor: null } }) },
      ...(Array.isArray(ventas) ? { tablas: { sale_confirmations: ventas } } : { errores: { sale_confirmations: ventas } }),
    });
    const sentry = sentryEspia();
    const { getChatOperations } = await cargarReal<typeof import("../../app/(marketplace)/chat/sales-actions")>("app/(marketplace)/chat/sales-actions.ts", {
      stubs: {
        "@sentry/nextjs": sentry,
        "@/lib/supabase/server": { createClient: async () => base.cliente },
        "@/lib/rate-limit": { enforce: async () => ({ ok: true }), chatReadRateLimit: {} },
      },
    });
    return { pagina: await getChatOperations({ chatId: CHAT }), sentry, pedida: base.peticiones.find(({ recurso }) => recurso === "sale_confirmations")?.url ?? "" };
  };
  // La solicitud es del 1 de diciembre; la venta se propuso semanas después.
  const { pagina, pedida } = await leer([{ id: VENTA, created_at: "2026-12-23T02:30:00.123456+00:00" }]);
  assert.deepEqual(pagina.items.map((op) => op.confirmBy), ["2026-12-26T02:30:00.123Z", undefined]);
  const filtros = new URL(pedida).searchParams;
  assert.deepEqual([filtros.get("id"), filtros.get("modo_cobro")], [`in.(${VENTA})`, "eq.directo"]);

  // Sin el plazo, el chat sigue enseñando sus ventas.
  const sinPlazo = await leer(FALLO);
  assert.equal(sinPlazo.pagina.error, undefined);
  assert.deepEqual(sinPlazo.pagina.items.map((op) => op.confirmBy), [undefined, undefined]);
  assert.equal(sinPlazo.sentry.captureException.llamadas.length, 1);
});

test("si la base ya no deja leer las ventas de un chat, se dice aparte de un fallo cualquiera", async () => {
  const leer = async (respuesta: RespuestaFalsa) => {
    const base = crearSupabaseFalso({ usuario: { id: VENDE }, rpc: { get_chat_operations: () => respuesta } });
    const { getChatOperations } = await cargarReal<typeof import("../../app/(marketplace)/chat/sales-actions")>("app/(marketplace)/chat/sales-actions.ts", {
      stubs: {
        "@sentry/nextjs": sentryEspia(),
        "@/lib/supabase/server": { createClient: async () => base.cliente },
        "@/lib/rate-limit": { enforce: async () => ({ ok: true }), chatReadRateLimit: {} },
      },
    });
    const { error, sinAcceso } = await getChatOperations({ chatId: CHAT });
    assert.equal(error, "No se pudieron consultar las operaciones. Reintenta.");
    return sinAcceso;
  };
  assert.equal(await leer({ status: 404, body: { code: "PT404", message: "Chat no disponible" } }), true);
  assert.equal(await leer(FALLO), undefined, "un fallo cualquiera se vuelve a intentar");
});

test("si la sesión se cerró, las ventas lo dicen y no se vuelven a pedir; si Auth no contestó, sí", async () => {
  const leer = async (auth: object) => {
    const { getChatOperations } = await cargarReal<typeof import("../../app/(marketplace)/chat/sales-actions")>("app/(marketplace)/chat/sales-actions.ts", {
      stubs: { "@sentry/nextjs": sentryEspia(), "@/lib/supabase/server": { createClient: async () => ({ auth }) }, "@/lib/rate-limit": {} },
    });
    return getChatOperations({ chatId: CHAT });
  };
  const cerrada = await leer(crearSupabaseFalso({ usuario: null }).cliente.auth);
  assert.deepEqual([cerrada.error, cerrada.sinAcceso], [SESION_CERRADA, true]);
  const caida = await leer({ getUser: async () => ({ data: { user: null }, error: new AuthRetryableFetchError("fetch failed", 0) }) });
  assert.deepEqual([caida.error, caida.sinAcceso], ["No se pudo conectar. Conservamos el chat; reintenta la consulta.", undefined]);
});
