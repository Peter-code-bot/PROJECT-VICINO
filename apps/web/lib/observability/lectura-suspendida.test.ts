/**
 * Una lectura que Vercel suspendio a medias no es una base lenta (VICINO-WEB-19).
 *
 * A un HEAD, Next le contesta en cuanto tiene las cabeceras y sigue pintando la
 * portada. Vercel suspende la funcion cuando ya no atiende a nadie, con la
 * lectura a medias, y la siguiente peticion la despierta: el reloj de 15 s salta
 * al momento y Sentry recibia un tiempo agotado de una respuesta que nadie
 * esperaba. El 20-dic-2026 salto a los 51 s; el 22, entre 15 y 20.
 *
 * Pasa por el sentry.server.config.ts real, con la integracion y supabase-js
 * reales. DSN sintetico, envio y red de mentira: nada sale de aqui.
 */
import assert from "node:assert/strict";
import test, { before, type TestContext } from "node:test";
import * as Sentry from "@sentry/nextjs";
import { createClient } from "@supabase/supabase-js";
import { fetchConLimite, LECTURA_SUSPENDIDA } from "../supabase/fetch-con-limite";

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

/** Un proceso despierto ve pasar cada segundo; uno suspendido se los salta y despierta de golpe. */
const despierto = (segundos: number): number[] => Array.from({ length: segundos }, () => 1_000);

type Reloj = "setTimeout" | "setInterval" | "Date";
const RELOJES: Reloj[] = ["setTimeout", "setInterval", "Date"];

/** Lo que llega a Sentry de dos lecturas sin respuesta si el tiempo pasa con estos saltos, en ms. */
async function sinContestar(t: TestContext, saltos: number[], relojes = RELOJES) {
  enviados = [];
  t.mock.timers.enable({ apis: relojes, now: Date.now() });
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
  for (const ms of saltos) t.mock.timers.tick(ms);
  await Promise.all(lecturas);
  t.mock.timers.reset();
  await Sentry.flush(2_000);
  return enviados.toSorted();
}

for (const [caso, saltos] of [
  ["la base no contesto en 15 s", despierto(15)],
  ["la base no contesto y ademas el proceso estuvo 4 s ocupado", [...despierto(8), 4_000, ...despierto(3)]],
] as const) {
  test(`${caso}: se reporta`, async (t) => {
    assert.deepEqual(await sinContestar(t, [...saltos]), ["TimeoutError: VICINO_READ_TIMEOUT", "VICINO_READ_TIMEOUT"]);
  });
}

// Si durmio es que ya no atendia a nadie: esa lectura no la esperaba nadie.
for (const [caso, saltos] of [
  ["desperto a los 51 s", [51_000]],
  ["desperto a los 18 s", [18_000]],
  ["desperto a los 6 s, con la respuesta ya perdida", [6_000, ...despierto(9)]],
] as const) {
  test(`la funcion estuvo suspendida y ${caso}: no se reporta`, async (t) => {
    assert.deepEqual(await sinContestar(t, [...saltos]), []);
  });
}

// Dormido en el ultimo segundo, el corte salta antes que la siguiente mirada: aqui
// el intervalo nunca llega a mirar y solo queda la del corte.
test("si el corte llega antes que la siguiente mirada, el mismo nota que durmio: no se reporta", async (t) => {
  t.mock.method(globalThis, "setInterval", () => 0);
  assert.deepEqual(await sinContestar(t, [18_000], ["setTimeout", "Date"]), []);
});

// Son todas las lecturas de la app, tambien en el telefono: un reloj olvidado por cada una se acumularia.
test("contestada, fallida, cortada o cancelada, la lectura no deja ningun reloj corriendo", async (t) => {
  t.mock.timers.enable({ apis: RELOJES, now: Date.now() });
  const abiertos = new Set<unknown>();
  const { setInterval: abrir, clearInterval: cerrar } = globalThis;
  t.mock.method(globalThis, "setInterval", (hacer: () => void, ms: number) => {
    const id = abrir(hacer, ms);
    abiertos.add(id);
    return id;
  });
  t.mock.method(globalThis, "clearInterval", (id: ReturnType<typeof setInterval>) => {
    abiertos.delete(id);
    cerrar(id);
  });
  const leer = (red: typeof fetch, signal?: AbortSignal) => fetchConLimite(red, SUPABASE)(`${SUPABASE}/rest/v1/profiles?select=id`, { signal });

  await leer(async () => Response.json([]));
  await assert.rejects(leer(async () => { throw new TypeError("fetch failed"); }), /fetch failed/);
  const cortada = leer(sinRespuesta);
  const cancelar = new AbortController();
  const cancelada = leer(sinRespuesta, cancelar.signal);
  assert.equal(abiertos.size, 2);
  cancelar.abort(new Error("la pantalla se fue"));
  await assert.rejects(cancelada, /la pantalla se fue/);
  for (const ms of despierto(15)) t.mock.timers.tick(ms);
  await assert.rejects(cortada, /VICINO_READ_TIMEOUT/);
  assert.equal(abiertos.size, 0);
});

// Lo decide la base (20261229001200): a la segunda persona del equipo se le dice que ya estaba cerrado.
test("resolver un reporte que ya estaba cerrado no es un fallo", async () => {
  enviados = [];
  Sentry.captureException(new Error("reporte ya decidido"));
  Sentry.captureException(new Error("reporte ya decidido por otra vía"));
  await Sentry.flush(2_000);
  assert.deepEqual(enviados, ["reporte ya decidido por otra vía"]);
});

// Un texto de `ignoreErrors` casa por trozo: callaria cualquier error que lo cite.
test("otro error que cite ese texto se reporta igual", async () => {
  enviados = [];
  Sentry.captureException(new Error(`invalid input syntax for type uuid: "${LECTURA_SUSPENDIDA}"`));
  await Sentry.flush(2_000);
  assert.equal(enviados.length, 1);
});
