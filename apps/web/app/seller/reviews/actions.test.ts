/** Responder una reseña que ya no existe: se dice, sin mandar a recargar para intentar otra vez algo que no se puede. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso } from "../../../lib/pruebas/supabase-falso";
import { pideActualizar } from "../../../lib/avisar-error";

test("la reseña ya no está: el aviso lo dice y no pide recargar", async () => {
  const { cliente } = crearSupabaseFalso({ usuario: { id: "00000000-0000-4000-8000-00000000000a" }, tablas: { reviews: [] } });
  const { respondToReview } = await cargarReal<typeof import("./actions")>("app/seller/reviews/actions.ts", {
    stubs: {
      "@sentry/nextjs": sentryEspia(),
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/lib/rate-limit": { enforce: async () => ({ ok: true }), writeRateLimit: null },
    },
  });
  const { error } = await respondToReview("00000000-0000-4000-8000-00000000000b", "Gracias");
  assert.equal(error, "Esta reseña ya no está disponible.");
  assert.equal(pideActualizar(error), false);
});
