/** Pasar la comunidad: lo que contesta la acción, también al repetirla porque no llegó la primera respuesta. */
import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type RespuestaFalsa } from "../../../lib/pruebas/supabase-falso";

type Acciones = typeof import("./acciones-mando");
const COMUNIDAD = "00000000-0000-4000-8000-000000000001";
const ANA = "00000000-0000-4000-8000-000000000002";
const PEDIDO = { community_id: COMUNIDAD, user_id: ANA };
const bien = (body: unknown): RespuestaFalsa => ({ status: 200, body });
const falla = (code: string, message: string): RespuestaFalsa => ({ status: 400, body: { code, message } });
const NO_ADMINISTRA = falla("42501", "Solo quien administra la comunidad puede pasarla.");

interface Entorno {
  usuario?: { id: string } | null;
  freno?: { ok: boolean; error?: string };
}

async function base(
  pasar: RespuestaFalsa,
  detalle: RespuestaFalsa = bien([{ mi_rol: "owner" }]),
  { usuario = { id: "u1" }, freno = { ok: true } }: Entorno = {},
) {
  const supabase = crearSupabaseFalso({
    usuario,
    rpc: { pasar_mando_comunidad: () => pasar, detalle_comunidad: () => detalle },
  });
  const sentry = sentryEspia();
  const refrescadas: string[] = [];
  const { pasarComunidad } = await cargarReal<Acciones>("app/(marketplace)/comunidades/acciones-mando.ts", {
    stubs: {
      "@sentry/nextjs": sentry,
      "@/lib/supabase/server": { createClient: async () => supabase.cliente },
      "@/lib/rate-limit": { enforce: async () => freno, writeRateLimit: null },
      "@/lib/revalidate-session": { revalidatePath: async (ruta: string) => void refrescadas.push(ruta) },
    },
  });
  return { pasarComunidad, sentry, refrescadas, peticiones: supabase.peticiones };
}

for (const rol of ["moderator", "member"] as const) {
  test(`dice que quien la pasó se queda como ${rol}, y se vuelven a leer sus páginas`, async () => {
    const b = await base(bien({ community_id: COMUNIDAD, user_id: ANA, mi_rol: rol }));
    assert.deepEqual(await b.pasarComunidad(PEDIDO), { data: { mi_rol: rol } });
    assert.deepEqual(b.peticiones.map((p) => [p.recurso, p.cuerpo]), [
      ["rpc/pasar_mando_comunidad", { p_community_id: COMUNIDAD, p_user_id: ANA }],
    ]);
    assert.deepEqual(b.refrescadas, [`/comunidades/${COMUNIDAD}`, `/comunidades/${COMUNIDAD}/administrar`, "/"]);
  });
}

test("sin sesión, con demasiados intentos o con datos que no son, no se llega a la base", async () => {
  const espera = "Demasiadas solicitudes. Espera un momento e intenta de nuevo.";
  for (const [entorno, pedido, error] of [
    [{ usuario: null }, PEDIDO, "Inicia sesión para continuar."],
    [{ freno: { ok: false, error: espera } }, PEDIDO, espera],
    [{}, { ...PEDIDO, user_id: "ana" }, "Datos inválidos."],
  ] as const) {
    const b = await base(bien({ mi_rol: "member" }), undefined, entorno);
    assert.deepEqual(await b.pasarComunidad(pedido), { error });
    assert.deepEqual([b.peticiones.length, b.refrescadas], [0, []]);
  }
});

for (const mi_rol of ["moderator", "member", ""]) {
  test(`repetirla cuando ya se había pasado no es un error (ahora soy «${mi_rol}»)`, async () => {
    const b = await base(NO_ADMINISTRA, bien([{ mi_rol }]));
    assert.deepEqual(await b.pasarComunidad(PEDIDO), { data: { mi_rol: null } });
    assert.equal(b.refrescadas.length, 3);
  });
}

test("si la sigo administrando, o no se pudo saber, un no es un no", async () => {
  const suspendida = await base(falla("42501", "Tu cuenta esta suspendida."));
  assert.deepEqual(await suspendida.pasarComunidad(PEDIDO), { error: "Tu cuenta está suspendida." });
  const sinSaber = await base(NO_ADMINISTRA, falla("57014", "canceling statement"));
  assert.deepEqual(await sinSaber.pasarComunidad(PEDIDO), { error: "Solo quien administra la comunidad puede pasarla." });
  const yaNoSeVe = await base(NO_ADMINISTRA, bien([]));
  assert.deepEqual(await yaNoSeVe.pasarComunidad(PEDIDO), { error: "Solo quien administra la comunidad puede pasarla." });
  assert.deepEqual([...suspendida.refrescadas, ...sinSaber.refrescadas, ...yaNoSeVe.refrescadas], []);
});

test("si la base todavía no sabe pasarla lo dice aparte, y no es un fallo que reportar", async () => {
  const b = await base(falla("PGRST202", "Could not find the function in the schema cache"));
  assert.deepEqual(await b.pasarComunidad(PEDIDO), { sinFuncion: true });
  assert.equal(b.sentry.captureException.llamadas.length, 0);
});

for (const [code, mensaje, reportados] of [
  ["23514", "Esa persona no puede administrar otra comunidad por ahora.", 0],
  ["P0002", "Esa persona no es miembro de la comunidad.", 0],
  ["40P01", "deadlock detected", 1],
] as const) {
  test(`un ${code} ${reportados ? "se reporta, y no enseña el mensaje del motor" : "llega con sus palabras"}`, async () => {
    const b = await base(falla(code, mensaje));
    assert.deepEqual(await b.pasarComunidad(PEDIDO), { error: reportados ? "Algo salió mal. Intenta de nuevo." : mensaje });
    assert.equal(b.sentry.captureException.llamadas.length, reportados);
  });
}
