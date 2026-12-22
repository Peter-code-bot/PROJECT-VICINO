/**
 * Guardar o quitar un favorito, dicho como la persona lo quiere.
 *
 * «Cámbialo» no se puede repetir: si el primer envío entró y su respuesta se perdió,
 * el segundo lo deshace. Diciendo cómo tiene que quedar, repetir no hace nada.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal, espia } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso } from "../../../lib/pruebas/supabase-falso";

const PRODUCTO = "00000000-0000-4000-8000-000000000001";

async function pedir(guardado: boolean, ...deseado: unknown[]) {
  const supabase = crearSupabaseFalso({ usuario: { id: "u1" }, tablas: { favorites: guardado ? [{ id: "f1" }] : [] } });
  const rutas = espia<[string]>();
  const { toggleFavorite } = await cargarReal<{ toggleFavorite: (id: string, ...resto: unknown[]) => Promise<unknown> }>(
    "app/(marketplace)/favoritos/actions.ts",
    {
      stubs: {
        "@sentry/nextjs": { captureException: () => undefined },
        "@/lib/supabase/server": { createClient: async () => supabase.cliente },
        "@/lib/rate-limit": { enforce: async () => ({ ok: true }), writeRateLimit: null },
        "@/lib/revalidate-session": { revalidatePath: async (ruta: string) => rutas(ruta) },
      },
    },
  );
  const resultado = await toggleFavorite(PRODUCTO, ...deseado);
  const escrituras = supabase.peticiones.map(({ metodo }) => metodo).filter((metodo) => metodo !== "GET");
  return { resultado, escrituras, rutas: rutas.llamadas.flat() };
}

for (const [caso, guardado, deseado, escrituras, queda] of [
  ["guardarlo", false, true, ["POST"], true],
  ["guardarlo cuando ya estaba", true, true, [], true],
  ["quitarlo", true, false, ["DELETE"], false],
  ["quitarlo cuando ya no estaba", false, false, [], false],
] as Array<[string, boolean, boolean, string[], boolean]>) {
  test(`${caso}: queda como se pidió y la lista se actualiza`, async () => {
    assert.deepEqual(await pedir(guardado, deseado), { resultado: { isFavorite: queda }, escrituras, rutas: ["/favoritos"] });
  });
}

test("una página abierta antes de este cambio no dice cómo lo quiere: se cambia, como siempre", async () => {
  assert.deepEqual((await pedir(false)).escrituras, ["POST"]);
  assert.deepEqual((await pedir(true)).escrituras, ["DELETE"]);
  assert.deepEqual((await pedir(true, "si")).escrituras, ["DELETE"], "algo que no es sí o no tampoco lo dice");
});
