/** Las ventas de un chat, por su ruta: contesta lo mismo que la acción, y solo a nuestra página. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal } from "../../../../lib/pruebas/cargar-real";

const SITIO = "https://vicinomarket.test";
const PEDIDO = { chatId: "c1", limit: 20 };
const RESPUESTA = { items: [], nextCursor: null, error: "Tu sesión se cerró.", sinAcceso: true };

async function pedir({ origin = SITIO, body = JSON.stringify(PEDIDO) } = {}) {
  const pedidos: unknown[] = [];
  const { POST } = await cargarReal<typeof import("./route")>("app/api/chat/operaciones/route.ts", {
    stubs: {
      "@/app/(marketplace)/chat/sales-actions": {
        getChatOperations: async (pedido: unknown) => { pedidos.push(pedido); return RESPUESTA; },
      },
    },
  });
  const respuesta = await POST(new Request(`${SITIO}/api/chat/operaciones`, { method: "POST", headers: { origin }, body }));
  return { pedidos, estado: respuesta.status, guardar: respuesta.headers.get("cache-control"), dice: await respuesta.json() as unknown };
}

test("contesta lo mismo que la acción, y la respuesta no se guarda", async () => {
  assert.deepEqual(await pedir(), { pedidos: [PEDIDO], estado: 200, guardar: "no-store", dice: RESPUESTA });
});

test("a otro sitio, o a un pedido que no se entiende, no le lee nada", async () => {
  for (const [caso, estado] of [[{ origin: "https://otro.test" }, 403], [{ body: "{" }, 400]] as const) {
    const visto = await pedir(caso);
    assert.deepEqual([visto.estado, visto.pedidos, visto.guardar], [estado, [], "no-store"]);
  }
});
