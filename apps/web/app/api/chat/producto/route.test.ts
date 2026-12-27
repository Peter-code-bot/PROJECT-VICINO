/** El producto de un chat, por su ruta: se buscan y se elige con las mismas acciones, y solo desde nuestra página. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { NextRequest } from "next/server";
import { cargarReal } from "../../../../lib/pruebas/cargar-real";

const SITIO = "https://vicinomarket.test";
const RESPUESTA = { error: "Inicia sesión para continuar.", code: "UNAUTHENTICATED" };

async function pedir(metodo: "POST" | "PATCH", { origin = SITIO, body = "{}" } = {}) {
  const pedidos: unknown[] = [];
  const anotar = (cual: string) => async (...datos: unknown[]) => { pedidos.push([cual, ...datos]); return RESPUESTA; };
  const ruta = await cargarReal<typeof import("./route")>("app/api/chat/producto/route.ts", {
    stubs: {
      "@/lib/net/anotar-sin-proxy": { anotarSinProxy: async () => {} },
      "@/app/(marketplace)/chat/actions": { getChatProducts: anotar("getChatProducts"), selectChatProduct: anotar("selectChatProduct") },
    },
  });
  const respuesta = await ruta[metodo](new NextRequest(`${SITIO}/api/chat/producto`, { method: metodo, headers: { origin }, body }));
  return { pedidos, estado: respuesta.status, guardar: respuesta.headers.get("cache-control"), dice: await respuesta.json() as unknown };
}

const CASOS = [
  ["POST", "getChatProducts", { chatId: "c1", sellerId: "u2", query: "taza" }],
  ["PATCH", "selectChatProduct", { chatId: "c1", productId: "p1", expectedRevision: 4 }],
] as const;

test("lo que se pide llega tal cual a la acción que toca, y vuelve lo que ella dice sin guardarse", async () => {
  for (const [metodo, accion, pedido] of CASOS) {
    // Ella revisa los datos y quién pregunta: también le llega lo que no se entiende.
    for (const datos of [pedido, {}, null]) {
      assert.deepEqual(await pedir(metodo, { body: JSON.stringify(datos) }), {
        pedidos: [[accion, datos]], estado: 200, guardar: "no-store", dice: RESPUESTA,
      });
    }
  }
});

test("a otro sitio, o a un pedido que no se entiende, no le lee ni le cambia nada", async () => {
  for (const [metodo, , pedido] of CASOS) {
    for (const [caso, estado] of [[{ origin: "https://otro.test", body: JSON.stringify(pedido) }, 403], [{ body: "{" }, 400]] as const) {
      const visto = await pedir(metodo, caso);
      assert.deepEqual([visto.estado, visto.pedidos, visto.guardar], [estado, [], "no-store"], metodo);
    }
  }
});
