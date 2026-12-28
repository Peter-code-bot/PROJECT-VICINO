/**
 * «Reseñas» y «Verificación» piden a la vez lo que no depende entre si: primero
 * la sesion y despues, en una sola espera, todo lo demas.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal, sentryEspia } from "../../lib/pruebas/cargar-real";
import { medirEsperas } from "../../lib/pruebas/medir-esperas";
import { crearSupabaseFalso } from "../../lib/pruebas/supabase-falso";

async function esperasDe(archivo: string): Promise<string[][]> {
  const { esperas, pedir, correr } = medirEsperas();
  const { cliente } = crearSupabaseFalso({
    usuario: { id: "10000000-0000-4000-8000-000000000001" },
    rpc: { tiene_consentimiento_biometrico: () => ({ status: 200, body: true }) },
    alPedir: async ({ recurso }) => {
      await pedir(recurso);
      return undefined;
    },
  });
  const { default: Pagina } = await cargarReal<{ default: () => Promise<unknown> }>(archivo, {
    stubs: {
      "@sentry/nextjs": sentryEspia(),
      "@/lib/supabase/server": { createClient: async () => cliente },
    },
    aislarEntrada: { reales: ["@vicino/shared", "@/lib/catalogo/estado-consulta", "@/lib/legal/vigentes"] },
  });
  await correr(Pagina());
  return esperas;
}

test("«Reseñas» hace una sola espera por sus cuatro lecturas", async () => {
  assert.deepEqual(await esperasDe("app/seller/reviews/page.tsx"), [["reviews", "reviews", "reviews", "sale_confirmations"]]);
});

test("«Verificación» hace una sola espera por sus cuatro lecturas", async () => {
  assert.deepEqual(await esperasDe("app/seller/verificacion/page.tsx"), [
    ["legal_documents", "rpc/tiene_consentimiento_biometrico", "seller_verification", "trust_level_verification"],
  ]);
});
