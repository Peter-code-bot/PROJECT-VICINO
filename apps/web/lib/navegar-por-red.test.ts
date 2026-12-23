/**
 * Varias personas navegando detrás de una misma IP: los datos de la sesión y el feed se
 * cuentan con el mismo tope que abrir páginas, cada uno en su cubeta. Que el proxy
 * también lo use y cuánto cabe lo vigila lib/comunidades/limite-invitacion.test.ts.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal, sentryEspia } from "./pruebas/cargar-real";

type Ruta = typeof import("../app/api/session/[resource]/route");
type Feed = Pick<typeof import("../app/(marketplace)/actions"), "getMoreFeedProducts">;

// Rango de documentación (RFC 5737): no es la IP de nadie.
const IP = "203.0.113.7";
const NAVEGAR = { limitador: "paginaRateLimit" };
const ERROR = "Espera un momento.";

/** Al tope, y apunta con qué se contó. */
function alTope() {
  const contado: Array<[unknown, string]> = [];
  const stubs = {
    "@sentry/nextjs": sentryEspia(),
    "@/lib/supabase/server": { createClient: async () => assert.fail("al tope no se consulta nada") },
    "next/headers": { headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) },
    "@/lib/rate-limit": {
      paginaRateLimit: NAVEGAR,
      getClientIp: () => IP,
      enforce: async (limitador: unknown, cubeta: string) => {
        contado.push([limitador, cubeta]);
        return { ok: false, error: ERROR };
      },
    },
  };
  return { contado, stubs };
}

test("los datos de la sesión se cuentan con el tope de navegar", async () => {
  const { contado, stubs } = alTope();
  const { GET } = await cargarReal<Ruta>("app/api/session/[resource]/route.ts", { stubs });
  const respuesta = await GET(new Request("https://vicino.invalid/api/session/home"), { params: Promise.resolve({ resource: "home" }) });
  assert.deepEqual([respuesta.status, await respuesta.json()], [429, { error: ERROR }]);
  assert.deepEqual(contado, [[NAVEGAR, `sesion:${IP}`]]);
});

test("bajar por el feed se cuenta con el tope de navegar", async () => {
  const { contado, stubs } = alTope();
  const { getMoreFeedProducts } = await cargarReal<Feed>("app/(marketplace)/actions.ts", { stubs });
  const cursor = "2026-12-01T10:00:00Z|00000000-0000-4000-8000-000000000001";
  assert.deepEqual(await getMoreFeedProducts(cursor), { items: [], nextCursor: null, error: ERROR });
  assert.deepEqual(contado, [[NAVEGAR, `feed:${IP}`]]);
});
