/**
 * Un reporte que la base rechaza a propósito no es un fallo: la ruta lo contesta
 * con su motivo. En Sentry solo dejaría quién reportó, qué y por qué.
 *
 * Pasa por el sentry.server.config.ts real, con la integración y supabase-js
 * reales. DSN sintético, envío y red de mentira: nada sale de aquí. Que la base
 * conteste esos textos lo comprueba scripts/test-reportes-comprobados-sql.ts.
 */
import assert from "node:assert/strict";
import test, { before } from "node:test";
import * as Sentry from "@sentry/nextjs";
import { createClient } from "@supabase/supabase-js";

const SUPABASE = "https://sintetico.supabase.invalid";
const DE_LA_BASE: Array<[string, number, string]> = [
  ["23505", 409, 'duplicate key value violates unique constraint "reports_reporter_target_unique"'],
  ["PT403", 403, "No puedes reportar tu propio contenido."],
  ["PT404", 404, "El contenido reportado no existe o fue eliminado."],
  ["PT429", 429, "Has enviado demasiados reportes. Espera un momento e intenta de nuevo."],
];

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

/** Lo que llega a Sentry cuando la base contesta eso al guardar un reporte. */
async function alGuardar(code: string, status: number, message: string) {
  enviados = [];
  const cliente = createClient(SUPABASE, "llave-anonima-sintetica", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: async () => Response.json({ code, message, details: null, hint: null }, { status }) },
  });
  const { error } = await cliente
    .from("reports")
    .insert({
      reporter_id: "00000000-0000-4000-8000-000000000001",
      target_type: "listing",
      target_id: "00000000-0000-4000-8000-000000000002",
      reason: "child_safety",
    })
    .select("id")
    .single();
  assert.equal(error?.code, code);
  await Sentry.flush(2_000);
  return enviados;
}

test("lo que la base rechaza a propósito no llega a Sentry", async () => {
  for (const [code, status, texto] of DE_LA_BASE) {
    assert.deepEqual(await alGuardar(code, status, texto), [], code);
  }
});

test("cualquier otro error al guardar un reporte sí llega, aunque cite uno de esos textos", async () => {
  for (const [code, status, texto] of [
    ["42501", 403, 'new row violates row-level security policy for table "reports"'],
    ["23505", 409, 'duplicate key value violates unique constraint "reports_pkey"'],
    ["22P02", 400, 'invalid input syntax for type uuid: "No puedes reportar tu propio contenido."'],
  ] as Array<[string, number, string]>) {
    assert.deepEqual(await alGuardar(code, status, texto), [texto], code);
  }
});
