/** Responder una reseña que ya no existe: se dice, sin mandar a recargar para intentar otra vez algo que no se puede. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type Fila } from "../../../lib/pruebas/supabase-falso";
import { pideActualizar } from "../../../lib/avisar-error";

async function responder(texto: string, reviews: Fila[] = []) {
  const { cliente, peticiones } = crearSupabaseFalso({ usuario: { id: "00000000-0000-4000-8000-00000000000a" }, tablas: { reviews } });
  const { respondToReview } = await cargarReal<typeof import("./actions")>("app/seller/reviews/actions.ts", {
    stubs: {
      "@sentry/nextjs": sentryEspia(),
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/lib/rate-limit": { enforce: async () => ({ ok: true }), writeRateLimit: null },
    },
  });
  const resultado = await respondToReview("00000000-0000-4000-8000-00000000000b", texto);
  return { resultado, escrituras: peticiones.filter(({ metodo }) => metodo === "PATCH") };
}

test("la reseña ya no está: el aviso lo dice y no pide recargar", async () => {
  const { resultado: { error } } = await responder("Gracias");
  assert.equal(error, "Esta reseña ya no está disponible.");
  assert.equal(pideActualizar(error), false);
});

test("una respuesta de puros espacios no borra la que ya estaba", async () => {
  const { resultado, escrituras } = await responder(" \n ", [{ id: "00000000-0000-4000-8000-00000000000b" }]);
  assert.match(String(resultado.error), /Escribe una respuesta/);
  assert.equal(escrituras.length, 0);
});

test("corregir una respuesta cambia solo la respuesta y su fecha", async () => {
  const { resultado, escrituras } = await responder("  Mil gracias ", [{ id: "00000000-0000-4000-8000-00000000000b" }]);
  assert.deepEqual(resultado, { success: true });
  const cuerpo = escrituras[0]?.cuerpo as Fila;
  assert.deepEqual(Object.keys(cuerpo).sort(), ["respuesta", "respuesta_fecha"]);
  assert.equal(cuerpo.respuesta, "Mil gracias");
});
