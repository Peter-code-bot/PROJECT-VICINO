/**
 * La tarjeta de una venta que falta confirmar, en los archivos reales: antes de cerrarla pregunta y dice lo que
 * cuesta.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { TRUST_POINTS } from "@vicino/shared";
import { buscarPorProp, cargarReal, WEB } from "../pruebas/cargar-real";
import { pintorDeCliente } from "../pruebas/pintar-cliente";
import type { ChatOperation } from "./operations";

const COMPRA = "00000000-0000-4000-8000-00000000000a";
const VENDE = "00000000-0000-4000-8000-00000000000b";
const VENTA = "00000000-0000-4000-8000-00000000000d";
const SOLICITUD = "00000000-0000-4000-8000-00000000000e";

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
