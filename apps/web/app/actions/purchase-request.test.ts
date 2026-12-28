/**
 * Cerrar la solicitud propia. Para la base, un cambio que no encuentra ninguna fila no es un
 * error: la acción mira si de verdad cambió la suya y, si no, dice qué pasó.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargarReal, sentryEspia } from "../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type RespuestaFalsa } from "../../lib/pruebas/supabase-falso";

type Acciones = typeof import("./purchase-request");

const YO = "10000000-0000-4000-8000-000000000001";
const SOLICITUD = "20000000-0000-4000-8000-000000000001";
const FRENO = "Demasiadas solicitudes. Intenta en un momento.";

interface Caso {
  id?: unknown;
  usuario?: { id: string } | null;
  /** Lo que contesta la base al cambio; sin ella, cambia una fila. */
  escritura?: () => RespuestaFalsa;
  /** El estado que se lee después, si no cambió ninguna; sin él, no la encuentra. */
  estado?: string;
  /** Lo que contesta la base a esa lectura, en lugar del estado. */
  lectura?: RespuestaFalsa;
  frenada?: boolean;
}

async function cerrar({ id = SOLICITUD, usuario = { id: YO }, escritura, estado, lectura, frenada = false }: Caso = {}) {
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario,
    tablas: { purchase_requests: estado ? [{ status: estado }] : [] },
    alPedir: async ({ metodo }) => (metodo === "PATCH" ? escritura?.() ?? { status: 200, body: [{ id: SOLICITUD }] } : lectura),
  });
  const sentry = sentryEspia();
  const { closePurchaseRequest } = await cargarReal<Acciones>("app/actions/purchase-request.ts", {
    stubs: {
      "@sentry/nextjs": sentry,
      "@/lib/supabase/server": { createClient: async () => cliente },
      "@/lib/rate-limit": { writeRateLimit: null, enforce: async () => (frenada ? { ok: false, error: FRENO } : { ok: true }) },
      "@/lib/media/read-stored-media": {},
      "@/lib/media/validate-image-output.server": {},
    },
  });
  const resultado = await closePurchaseRequest(id);
  return { resultado, peticiones, reportes: sentry.captureException.llamadas.length };
}

const SIN_CAMBIO = () => ({ status: 200, body: [] });
const NO_SE_PUDO = { error: "No pudimos cerrar tu solicitud. Intenta de nuevo." };
const NO_SE_SABE = { error: "No sabemos si se cerró. Revisa tu conexión y vuelve a intentarlo." };

test("cierra solo la propia, solo si sigue abierta, y no toca nada más que su estado", async () => {
  const { resultado, peticiones } = await cerrar();
  assert.deepEqual(resultado, { status: "closed" });
  assert.equal(peticiones.length, 1);
  const { metodo, recurso, url, cuerpo } = peticiones[0]!;
  assert.deepEqual({ metodo, recurso, cuerpo }, { metodo: "PATCH", recurso: "purchase_requests", cuerpo: { status: "closed" } });
  assert.deepEqual(Object.fromEntries(new URL(url).searchParams), {
    id: `eq.${SOLICITUD}`, buyer_id: `eq.${YO}`, status: "eq.open", select: "id",
  });
});

for (const [caso, estado, message] of [
  ["ya estaba cerrada", "closed", "Tu solicitud ya estaba cerrada."],
  ["ya venció", "expired", "Tu solicitud ya venció."],
  ["no es de quien tiene la sesión, o ya no existe", undefined, "No encontramos tu solicitud. Actualizamos la página."],
] as const) {
  test(`si no cambió ninguna fila porque ${caso}, lo dice, y no es un fallo`, async () => {
    const { resultado, peticiones, reportes } = await cerrar({ escritura: SIN_CAMBIO, estado });
    assert.deepEqual(resultado, { status: "not_open", message });
    const leida = new URL(peticiones[1]!.url).searchParams;
    assert.deepEqual([leida.get("id"), leida.get("buyer_id")], [`eq.${SOLICITUD}`, `eq.${YO}`], "mira la suya");
    assert.equal(reportes, 0);
  });
}

test("si no cambió ninguna fila y sigue abierta, no la da por cerrada", async () => {
  assert.deepEqual((await cerrar({ escritura: SIN_CAMBIO, estado: "open" })).resultado, NO_SE_PUDO);
});

test("si no cambió ninguna fila y no se puede leer cómo está, no dice que falló: pudo cerrarla el toque de antes", async () => {
  const { resultado } = await cerrar({ escritura: SIN_CAMBIO, lectura: { status: 503, body: { message: "upstream connect error" } } });
  assert.deepEqual(resultado, NO_SE_SABE);
});

test("a una cuenta que no puede escribir se le dice, y no es un fallo", async () => {
  const { resultado, reportes } = await cerrar({
    escritura: () => ({ status: 403, body: { code: "42501", message: 'new row violates row-level security policy for table "purchase_requests"' } }),
  });
  assert.deepEqual(resultado, { error: "Tu cuenta no puede cerrar esta solicitud." });
  assert.equal(reportes, 0);
});

test("otro rechazo de la base: texto nuestro para la persona y el detalle en Sentry", async () => {
  const { resultado, reportes } = await cerrar({
    escritura: () => ({ status: 400, body: { code: "23514", message: 'new row for relation "purchase_requests" violates check constraint "x"' } }),
  });
  assert.deepEqual(resultado, NO_SE_PUDO);
  assert.equal(reportes, 1);
});

test("si la respuesta se pierde no dice que falló: pudo cerrarse", async () => {
  const cortada = await cerrar({ escritura: () => { throw new TypeError("fetch failed"); } });
  assert.deepEqual(cortada.resultado, NO_SE_SABE);
  const caida = await cerrar({ escritura: () => ({ status: 503, body: { message: "upstream connect error" } }) });
  assert.deepEqual(caida.resultado, NO_SE_SABE);
});

for (const [caso, opciones, error] of [
  ["sin sesión", { usuario: null }, "No pudimos comprobar tu sesión. Revisa tu conexión o vuelve a entrar."],
  ["con el freno puesto", { frenada: true }, FRENO],
  ["con un id que no lo es", { id: "1 or true" }, NO_SE_PUDO.error],
  ["sin id", { id: null }, NO_SE_PUDO.error],
] as const) {
  test(`${caso} no se escribe nada`, async () => {
    const { resultado, peticiones } = await cerrar(opciones);
    assert.deepEqual(resultado, { error });
    assert.deepEqual(peticiones, []);
  });
}

for (const [caso, suspendida, message, rechazo] of [
  ["una cuenta suspendida lee que lo está", true, "Tu cuenta está suspendida. Escríbenos a admin@vicinomarket.com.", { status: 403, code: "42501" }],
  ["otro permiso que falte se dice como siempre", false, "Tu cuenta no puede publicar esta solicitud.", { status: 403, code: "42501" }],
  ["quien publicó muchas seguidas lee que espere", false, "Publicaste muchas solicitudes seguidas. Espera un minuto e intenta de nuevo.", { status: 429, code: "PT429" }],
] as const) {
  test(`al publicar una solicitud, ${caso}`, async () => {
    const { cliente } = crearSupabaseFalso({
      usuario: { id: YO },
      tablas: { profiles: [{ is_hidden: suspendida }] },
      rpc: { create_purchase_request_v2: () => ({ status: rechazo.status, body: { code: rechazo.code, message: "forbidden" } }) },
    });
    const { createPurchaseRequest } = await cargarReal<Acciones>("app/actions/purchase-request.ts", {
      stubs: {
        "@sentry/nextjs": sentryEspia(),
        "@/lib/supabase/server": { createClient: async () => cliente },
        "@/lib/rate-limit": { writeRateLimit: null, enforce: async () => ({ ok: true }) },
        "@/lib/media/read-stored-media": {},
        "@/lib/media/validate-image-output.server": {},
      },
    });
    const pedido = { operation_id: SOLICITUD, request_title: "Busco una silla", request_lat: 19.04, request_lng: -98.2, category_slugs: ["comida"] };
    assert.deepEqual(await createPurchaseRequest(pedido), { status: "rejected", message });
  });
}
