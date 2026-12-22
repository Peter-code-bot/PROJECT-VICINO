/**
 * El inicio pide las 300 publicaciones más cercanas para ordenar sus filas. Esa
 * cifra es solo del servidor: la acción que el navegador puede llamar sigue en 100.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal } from "../pruebas/cargar-real";
import { crearSupabaseFalso } from "../pruebas/supabase-falso";

type Acciones = { getNearbyProducts: (...parametros: unknown[]) => Promise<{ products: unknown[]; error?: string }> };

test("desde el navegador no se piden más de 100 publicaciones, se mande lo que se mande", async () => {
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: null,
    rpc: { search_nearby_products_v4: () => ({ status: 200, body: [] }) },
  });
  const { getNearbyProducts } = await cargarReal<Acciones>("lib/geo/actions.ts", {
    stubs: {
      "next/headers": { headers: async () => new Headers() },
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/lib/rate-limit": { enforce: async () => ({ ok: true }), getClientIp: () => "ip", readHeavyRateLimit: {} },
    },
  });
  await getNearbyProducts({ lat: 19.0437, lng: -98.1987, limit: 5000, tope: 5000, maximo: 5000 }, 5000);
  assert.deepEqual(peticiones.map(({ cuerpo }) => (cuerpo as { result_limit: number }).result_limit), [100]);
});
