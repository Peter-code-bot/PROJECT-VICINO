/**
 * Guardar o quitar un favorito, dicho como la persona lo quiere.
 *
 * «Cámbialo» no se puede repetir: si el primer envío entró y su respuesta se perdió,
 * el segundo lo deshace. Diciendo cómo tiene que quedar, repetir no hace nada.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal, espia } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type RespuestaFalsa } from "../../../lib/pruebas/supabase-falso";
import { REGLA_DE_GUARDAR } from "./clasificar-favorito";

const PRODUCTO = "00000000-0000-4000-8000-000000000001";

/** `alGuardar`: lo que contesta la base al guardarlo, si no es que sí. */
async function pedir(guardado: boolean, deseado?: unknown, alGuardar?: RespuestaFalsa) {
  const supabase = crearSupabaseFalso({
    usuario: { id: "u1" }, tablas: { favorites: guardado ? [{ id: "f1" }] : [] },
    alPedir: ({ metodo }) => (metodo === "POST" ? alGuardar : undefined),
  });
  const rutas = espia<[string]>();
  const reportes = espia<[unknown, ...unknown[]]>();
  const { toggleFavorite } = await cargarReal<{ toggleFavorite: (id: string, ...resto: unknown[]) => Promise<unknown> }>(
    "app/(marketplace)/favoritos/actions.ts",
    {
      stubs: {
        "@sentry/nextjs": { captureException: reportes },
        "@/lib/supabase/server": { createClient: async () => supabase.cliente },
        "@/lib/rate-limit": { enforce: async () => ({ ok: true }), writeRateLimit: null },
        "@/lib/revalidate-session": { revalidatePath: async (ruta: string) => rutas(ruta) },
      },
    },
  );
  const resultado = await toggleFavorite(PRODUCTO, deseado);
  const escrituras = supabase.peticiones.map(({ metodo }) => metodo).filter((metodo) => metodo !== "GET");
  return { resultado, escrituras, rutas: rutas.llamadas.flat(), reportes: reportes.llamadas.length };
}

for (const [caso, guardado, deseado, escrituras, queda] of [
  ["guardarlo", false, true, ["POST"], true],
  ["guardarlo cuando ya estaba", true, true, [], true],
  ["quitarlo", true, false, ["DELETE"], false],
  ["quitarlo cuando ya no estaba", false, false, [], false],
] as Array<[string, boolean, boolean, string[], boolean]>) {
  test(`${caso}: queda como se pidió y la lista se actualiza`, async () => {
    assert.deepEqual(await pedir(guardado, deseado), { resultado: { isFavorite: queda }, escrituras, rutas: ["/favoritos"], reportes: 0 });
  });
}

test("una página abierta antes de este cambio no dice cómo lo quiere: se cambia, como siempre", async () => {
  assert.deepEqual((await pedir(false)).escrituras, ["POST"]);
  assert.deepEqual((await pedir(true)).escrituras, ["DELETE"]);
  assert.deepEqual((await pedir(true, "si")).escrituras, ["DELETE"], "algo que no es sí o no tampoco lo dice");
});

const noLaDeja = (regla: string): RespuestaFalsa => ({
  status: 403, body: { code: "42501", details: null, hint: null, message: `new row violates row-level security policy${regla} for table "favorites"` },
});

test("si quien vende la pausó con la ficha abierta, dice que ya no está y no cuenta como un fallo", async () => {
  assert.deepEqual(await pedir(false, true, noLaDeja(` "${REGLA_DE_GUARDAR}"`)), {
    resultado: { error: "Esta publicación ya no está disponible." }, escrituras: ["POST"], rutas: [], reportes: 0,
  });
});

test("cualquier otro rechazo al guardarla sí queda anotado, y no le echa la culpa a la publicación", async () => {
  assert.deepEqual(await pedir(false, true, noLaDeja("")), {
    resultado: { error: "No se pudo agregar a favoritos. Intenta de nuevo." }, escrituras: ["POST"], rutas: [], reportes: 1,
  });
});
