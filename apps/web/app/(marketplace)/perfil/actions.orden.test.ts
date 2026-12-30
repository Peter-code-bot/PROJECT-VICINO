/** Guardar el orden de la tienda: una consulta por publicacion, asi que la lista lleva tope y forma. */
import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";

type Acciones = typeof import("./actions");
const UID = "00000000-0000-4000-8000-000000000001";
// Como los de las publicaciones de ejemplo: no son de ninguna version de uuid.
const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;

async function guardar(lista: unknown) {
  const escrituras: unknown[][] = [];
  const { updateProductsOrder } = await cargarReal<Acciones>("app/(marketplace)/perfil/actions.ts", {
    stubs: {
      "@/lib/supabase/server": {
        createClient: async () => ({
          auth: { getUser: async () => ({ data: { user: { id: UID } } }) },
          from: (tabla: string) => ({
            update: (cambio: object) => ({
              eq: (_id: string, cual: string) => ({
                eq: async (columna: string, quien: string) => { escrituras.push([tabla, cambio, cual, columna, quien]); return { error: null }; },
              }),
            }),
          }),
        }),
      },
      "@/lib/rate-limit": { writeRateLimit: null, enforce: async () => ({ ok: true }) },
      "@/lib/revalidate-session": { revalidatePath: async () => {} },
      "next/headers": { cookies: async () => ({ get: () => undefined, delete: () => undefined }) },
      "@sentry/nextjs": sentryEspia(),
    },
  });
  return { respuesta: await updateProductsOrder(lista as Parameters<typeof updateProductsOrder>[0]), escrituras };
}

test("guarda cada lugar, y solo en lo de quien lo pide", async () => {
  const { respuesta, escrituras } = await guardar([{ id: id(1), sort_order: 0 }, { id: id(2), sort_order: 1 }]);
  assert.deepEqual(respuesta, { success: true });
  assert.deepEqual(escrituras, [
    ["products_services", { sort_order: 0 }, id(1), "creador_id", UID],
    ["products_services", { sort_order: 1 }, id(2), "creador_id", UID],
  ]);
});

test("una lista enorme o mal hecha no llega a la base", async () => {
  const enorme = Array.from({ length: 501 }, (_, n) => ({ id: id(n), sort_order: n }));
  for (const lista of [enorme, [{ id: "no-es-un-id", sort_order: 0 }], [{ id: id(1), sort_order: -1 }], [{ id: id(1), sort_order: "0" }], null, {}]) {
    const { respuesta, escrituras } = await guardar(lista);
    assert.deepEqual(respuesta, { error: "No se pudo guardar el nuevo orden. Intenta de nuevo." });
    assert.equal(escrituras.length, 0);
  }
});
