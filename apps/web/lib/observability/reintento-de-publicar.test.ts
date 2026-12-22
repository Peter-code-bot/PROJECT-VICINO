/**
 * Volver a publicar algo que ya se guardó no es un fallo.
 *
 * El formulario repite el id en cada intento. Si el anterior se guardó y solo se
 * perdió la respuesta, la base contesta que ese id ya existe y createProduct
 * sigue por updateProductFull. La integración de Supabase lo mandaba a Sentry.
 *
 * Pasa por el sentry.server.config.ts real, con la integración y supabase-js
 * reales. DSN sintético, envío y red de mentira: nada sale de aquí.
 */
import assert from "node:assert/strict";
import test, { before } from "node:test";
import * as Sentry from "@sentry/nextjs";
import { createClient } from "@supabase/supabase-js";

const SUPABASE = "https://sintetico.supabase.invalid";

type Sobre = [unknown, Array<[{ type: string }, { exception?: { values?: Array<{ value?: string }> } }]>];

let enviados: Array<string | undefined> = [];

before(async () => {
  process.env.SENTRY_DSN = "https://sintetico@sintetico.invalid/1";
  process.env.NEXT_PUBLIC_SUPABASE_URL = SUPABASE;
  await import("../../sentry.server.config");
  const transporte = Sentry.getClient()?.getTransport();
  assert.ok(transporte, "sentry.server.config.ts no inicio el cliente");
  transporte.send = async (sobre) => {
    for (const [cabecera, evento] of (sobre as unknown as Sobre)[1]) {
      if (cabecera.type === "event") enviados.push(evento.exception?.values?.[0]?.value);
    }
    return { statusCode: 200 };
  };
  transporte.flush = async () => true;
});

/** Lo que llega a Sentry cuando publicar termina así. */
async function alPublicar(responder: typeof fetch) {
  enviados = [];
  const cliente = createClient(SUPABASE, "llave-anonima-sintetica", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: responder },
  });
  const { error } = await cliente
    .from("products_services")
    .insert({ id: "00000000-0000-4000-8000-000000000001", titulo: "Silla" })
    .select("id, slug, categoria")
    .single();
  assert.ok(error);
  await Sentry.flush(2_000);
  return enviados;
}

const llaveRepetida = (llave: string) => `duplicate key value violates unique constraint "${llave}"`;
const rechazo = (code: string, message: string): typeof fetch => async () =>
  Response.json({ code, message, details: null, hint: null }, { status: 409 });

test("el reintento de una publicación que sí se guardó no llega a Sentry", async () => {
  assert.deepEqual(await alPublicar(rechazo("23505", llaveRepetida("products_services_pkey"))), []);
});

test("cualquier otro fallo al publicar sí llega: otra llave, un permiso o la conexión del servidor", async () => {
  for (const [code, texto] of [
    ["23505", llaveRepetida("products_services_slug_key")],
    ["23505", llaveRepetida("media_assets_pkey")],
    ["42501", "permission denied for table products_services"],
  ] as Array<[string, string]>) {
    assert.deepEqual(await alPublicar(rechazo(code, texto)), [texto]);
  }
  assert.deepEqual(await alPublicar(async () => { throw new TypeError("fetch failed"); }), ["TypeError: fetch failed"]);
});
