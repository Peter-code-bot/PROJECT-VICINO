/** Las ventas de un chat, por su ruta: se leen, se proponen y se contestan con las mismas acciones, y solo desde nuestra página. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { NextRequest } from "next/server";
import { cargarReal } from "../../../../lib/pruebas/cargar-real";

const SITIO = "https://vicinomarket.test";
const PEDIDO = { chatId: "c1", limit: 20 };
const RESPUESTA = { items: [], nextCursor: null, error: "Tu sesión se cerró.", sinAcceso: true };

async function pedir({ metodo = "POST" as "POST" | "PATCH" | "PUT", origin = SITIO, body = JSON.stringify(PEDIDO) } = {}) {
  const pedidos: unknown[] = [];
  const anotar = (cual?: string) => async (...datos: unknown[]) => { pedidos.push(cual ? [cual, ...datos] : datos[0]); return RESPUESTA; };
  const ruta = await cargarReal<typeof import("./route")>("app/api/chat/operaciones/route.ts", {
    stubs: {
      "@/lib/net/anotar-sin-proxy": { anotarSinProxy: async () => {} },
      "@/app/(marketplace)/chat/sales-actions": { getChatOperations: anotar() },
      "@/app/(marketplace)/chat/actions": {
        confirmSale: anotar("confirmSale"), cancelSale: anotar("cancelSale"), respondPurchaseIntent: anotar("respondPurchaseIntent"),
        createSaleConfirmation: anotar("createSaleConfirmation"),
      },
    },
  });
  const respuesta = await ruta[metodo](new NextRequest(`${SITIO}/api/chat/operaciones`, { method: metodo, headers: { origin }, body }));
  return { pedidos, estado: respuesta.status, guardar: respuesta.headers.get("cache-control"), dice: await respuesta.json() as unknown };
}

test("contesta lo mismo que la acción, y la respuesta no se guarda", async () => {
  assert.deepEqual(await pedir(), { pedidos: [PEDIDO], estado: 200, guardar: "no-store", dice: RESPUESTA });
});

test("a otro sitio, o a un pedido que no se entiende, no le lee ni le guarda nada", async () => {
  for (const metodo of ["POST", "PATCH", "PUT"] as const) {
    for (const [caso, estado] of [[{ origin: "https://otro.test" }, 403], [{ body: "{" }, 400]] as const) {
      const visto = await pedir({ metodo, ...caso });
      assert.deepEqual([visto.estado, visto.pedidos, visto.guardar], [estado, [], "no-store"], metodo);
    }
  }
});

test("una venta que se propone llega tal cual, con su clave, y vuelve lo que dice la acción", async () => {
  const propuesta = { productId: "p1", chatId: "c1", expectedRevision: 4, idempotencyKey: "k1", precioAcordado: 90, cantidad: 1, notas: "Con caja" };
  // Ella revisa los datos: también le llega lo que no se entiende.
  for (const pedido of [propuesta, {}, null]) {
    assert.deepEqual(await pedir({ metodo: "PUT", body: JSON.stringify(pedido) }), {
      pedidos: [["createSaleConfirmation", pedido]], estado: 200, guardar: "no-store", dice: RESPUESTA,
    });
  }
});

test("lo que se contesta en una venta llega a la acción que toca, y vuelve lo que ella dice", async () => {
  const contestar = (respuesta: unknown) => pedir({ metodo: "PATCH", body: JSON.stringify(respuesta) });
  const propuesta = { price: 90, quantity: 1, notes: "Con caja" };
  for (const [respuesta, llamada] of [
    [{ accion: "accept", solicitud: "m1", venta: null, propuesta }, ["respondPurchaseIntent", { ...propuesta, messageId: "m1", action: "aceptar" }]],
    [{ accion: "accept", solicitud: "m1", venta: null }, ["respondPurchaseIntent", { messageId: "m1", action: "aceptar" }]],
    [{ accion: "reject", solicitud: "m1", venta: null }, ["respondPurchaseIntent", { messageId: "m1", action: "rechazar" }]],
    // Una venta que nació de una solicitud se cierra como venta.
    [{ accion: "reject", solicitud: "m1", venta: "v1" }, ["cancelSale", "v1", "Operación cerrada desde el chat"]],
    [{ accion: "confirm", solicitud: "m1", venta: "v1" }, ["confirmSale", "v1"]],
  ] as const) {
    assert.deepEqual(await contestar(respuesta), { pedidos: [llamada], estado: 200, guardar: "no-store", dice: RESPUESTA });
  }
  // Lo que ya no se puede contestar, o no dice qué, no llega a ninguna.
  for (const respuesta of [{ accion: "confirm", solicitud: "m1", venta: null }, { accion: "accept", solicitud: null, venta: "v1" }, { accion: "borrar", venta: "v1" }, {}, null]) {
    assert.deepEqual(await contestar(respuesta), { pedidos: [], estado: 200, guardar: "no-store", dice: { error: "Esta acción ya no está disponible." } });
  }
});
