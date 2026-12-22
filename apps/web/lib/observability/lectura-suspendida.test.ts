/**
 * Una lectura que Vercel suspendio a medias no es una base lenta (VICINO-WEB-19).
 *
 * A un HEAD, Next le contesta en cuanto tiene las cabeceras y sigue pintando la
 * portada. Vercel suspende la funcion cuando ya no atiende a nadie, con la
 * lectura a medias, y la siguiente peticion la despierta casi un minuto despues:
 * el reloj de 15 s salta al momento y Sentry recibia un tiempo agotado de una
 * respuesta que nadie esperaba. El 20-dic-2026 salto a los 51 s.
 *
 * Pasa por el sentry.server.config.ts real, con la integracion y supabase-js
 * reales. DSN sintetico, envio y red de mentira: nada sale de aqui.
 */
import assert from "node:assert/strict";
import test, { before, type TestContext } from "node:test";
import * as Sentry from "@sentry/nextjs";
import { createClient } from "@supabase/supabase-js";
import { fetchConLimite, LECTURA_SUSPENDIDA, LIMITE_LECTURA_MS } from "../supabase/fetch-con-limite";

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

const sinRespuesta: typeof fetch = (_url, init) =>
  new Promise((_responder, fallar) => {
    init?.signal?.addEventListener("abort", () => fallar(init.signal?.reason), { once: true });
  });

/** Lo que llega a Sentry de dos lecturas sin respuesta cuyo reloj salta `ms` despues de empezar. */
async function cortadasA(t: TestContext, ms: number) {
  enviados = [];
  const inicio = Date.now();
  let transcurrido = 0;
  t.mock.method(Date, "now", () => inicio + transcurrido);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const cliente = createClient(SUPABASE, "llave-anonima-sintetica", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: fetchConLimite(sinRespuesta, SUPABASE) },
  });
  const lecturas = [
    // La integracion de Supabase reporta el error que devuelve la consulta.
    Promise.resolve(cliente.from("profiles").select("id")),
    // La portada lo lanza y lo reporta ella (lib/home-session-data.ts).
    Promise.resolve(cliente.from("products_services").select("id").throwOnError()).catch((error: unknown) => {
      Sentry.captureException(error, { tags: { action: "feed_initial" } });
    }),
  ];
  for (let i = 0; i < 20; i++) await new Promise((seguir) => setImmediate(seguir));
  transcurrido = ms;
  t.mock.timers.tick(LIMITE_LECTURA_MS);
  await Promise.all(lecturas);
  t.mock.timers.reset();
  await Sentry.flush(2_000);
  return enviados.toSorted();
}

for (const retraso of [0, 4_000]) {
  test(`si el reloj salta con ${retraso / 1_000} s de retraso, la base no contesto: se reporta`, async (t) => {
    assert.deepEqual(await cortadasA(t, LIMITE_LECTURA_MS + retraso), ["TimeoutError: VICINO_READ_TIMEOUT", "VICINO_READ_TIMEOUT"]);
  });
}

test("si salta mucho despues, la funcion estuvo suspendida y nadie esperaba: no se reporta", async (t) => {
  assert.deepEqual(await cortadasA(t, 51_000), []);
});

// Un texto de `ignoreErrors` casa por trozo: callaria cualquier error que lo cite.
test("otro error que cite ese texto se reporta igual", async () => {
  enviados = [];
  Sentry.captureException(new Error(`invalid input syntax for type uuid: "${LECTURA_SUSPENDIDA}"`));
  await Sentry.flush(2_000);
  assert.equal(enviados.length, 1);
});
