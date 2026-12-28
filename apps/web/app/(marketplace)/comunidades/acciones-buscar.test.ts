/** Buscar una comunidad por su nombre: que se le pide a la base, y que se contesta cuando no puede. */
import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type RespuestaFalsa } from "../../../lib/pruebas/supabase-falso";

type Acciones = typeof import("./acciones-buscar");
const VECINOS = { id: "00000000-0000-4000-8000-000000000001", nombre: "Vecinos", foto_path: null };
const falla = (code: string, message = "Mensaje del motor"): RespuestaFalsa => ({ status: 400, body: { code, message } });

async function base(
  respuesta: RespuestaFalsa = { status: 200, body: [VECINOS] },
  usuario: { id: string } | null = { id: "u1" },
  freno: { ok: boolean; error?: string } = { ok: true },
) {
  const supabase = crearSupabaseFalso({ usuario, rpc: { buscar_comunidades: () => respuesta } });
  const sentry = sentryEspia();
  const frenos: string[] = [];
  const { buscarComunidades } = await cargarReal<Acciones>("app/(marketplace)/comunidades/acciones-buscar.ts", {
    stubs: {
      "@sentry/nextjs": sentry,
      "@/lib/supabase/server": { createClient: async () => supabase.cliente },
      "@/lib/rate-limit": {
        enforce: async (_limite: unknown, clave: string) => {
          frenos.push(clave);
          return freno;
        },
        readHeavyRateLimit: null,
      },
    },
  });
  return { buscarComunidades, sentry, frenos, pedidos: () => supabase.peticiones.map((p) => [p.recurso, p.cuerpo]) };
}

test("manda el texto sin espacios de más y la ubicación, y el freno es de cada persona", async () => {
  const b = await base();
  assert.deepEqual(await b.buscarComunidades({ texto: "  los   vecinos ", lat: 19.04, lng: -98.2 }), {
    data: [{ ...VECINOS, foto_url: null }],
  });
  assert.deepEqual(b.pedidos(), [
    ["rpc/buscar_comunidades", { p_texto: "los vecinos", result_limit: 20, p_lat: 19.04, p_lng: -98.2 }],
  ]);
  assert.deepEqual(b.frenos, ["com-buscar:u1"]);
});

test("sin ubicación, o con la mitad, busca igual y no manda ninguna", async () => {
  const b = await base();
  await b.buscarComunidades({ texto: "vecinos", lat: null, lng: null });
  await b.buscarComunidades({ texto: "vecinos", lat: 19.04, lng: null });
  assert.deepEqual(b.pedidos(), Array(2).fill(["rpc/buscar_comunidades", { p_texto: "vecinos", result_limit: 20 }]));
});

test("sin sesión, con demasiadas búsquedas o con menos de tres letras, no se llega a la base", async () => {
  const sinSesion = await base(undefined, null);
  assert.deepEqual(await sinSesion.buscarComunidades({ texto: "vecinos", lat: null, lng: null }), {
    error: "Inicia sesión para continuar.",
  });
  const error = "Demasiadas solicitudes. Espera un momento e intenta de nuevo.";
  const frenada = await base(undefined, undefined, { ok: false, error });
  assert.deepEqual(await frenada.buscarComunidades({ texto: "vecinos", lat: null, lng: null }), { error });
  const b = await base();
  assert.deepEqual(await b.buscarComunidades({ texto: " ve ", lat: null, lng: null }), { error: "Escribe de 3 a 60 letras." });
  assert.deepEqual([...sinSesion.pedidos(), ...frenada.pedidos(), ...b.pedidos()], []);
});

test("si la base todavía no sabe buscar lo dice aparte, y no es un fallo que reportar", async () => {
  const b = await base(falla("PGRST202"));
  assert.deepEqual(await b.buscarComunidades({ texto: "vecinos", lat: null, lng: null }), { sinBuscador: true });
  assert.equal(b.sentry.captureException.llamadas.length, 0);
});

for (const [code, reportados] of [["22023", 0], ["42501", 0], ["57014", 1]] as const) {
  test(`un ${code} se contesta sin el mensaje del motor y ${reportados ? "se reporta" : "no se reporta"}`, async () => {
    const b = await base(falla(code, "canceling statement due to statement timeout"));
    const r = await b.buscarComunidades({ texto: "vecinos", lat: null, lng: null });
    assert.ok("error" in r);
    assert.doesNotMatch(r.error, /statement/);
    assert.equal(b.sentry.captureException.llamadas.length, reportados);
  });
}
