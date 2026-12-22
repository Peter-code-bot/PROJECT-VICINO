/**
 * Una consulta que cancelamos nosotros no es un error (VICINO-WEB-20 y WEB-21).
 *
 * @supabase/sentry-js-integration reporta todo `res.error`, y supabase-js
 * devuelve como error tambien la peticion que cortamos con abort(). El latido de
 * presencia lo hace cada vez que la pantalla se oculta, y las metricas, al salir
 * o al pasar su limite: Sentry recibia «AbortError» sin que nada fallara.
 *
 * Pasa por el instrumentation-client.ts real, con la integracion y supabase-js
 * reales. DSN sintetico, transporte y fetch de mentira: nada sale a la red.
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test, { before, beforeEach } from "node:test";
import * as Sentry from "@sentry/nextjs";
import { createClient } from "@supabase/supabase-js";

const requerir = createRequire(import.meta.url);

type Item = [{ type: string }, { exception?: { values?: Array<{ value?: string }> } }];

let errores: string[] = [];

before(async () => {
  process.env.NEXT_PUBLIC_SENTRY_DSN = "https://sintetico@sintetico.invalid/2";
  // En Node, "@sentry/nextjs" es el build de servidor y no trae makeFetchTransport.
  (requerir("@sentry/nextjs") as Record<string, unknown>).makeFetchTransport = () => ({
    send: async ([, items]: [unknown, Item[]]) => {
      for (const [cabecera, evento] of items) {
        if (cabecera.type === "event") errores.push(evento.exception?.values?.[0]?.value ?? "sin mensaje");
      }
      return { statusCode: 200 };
    },
    flush: async () => true,
  });
  await import("../../instrumentation-client");
  // La integracion no toca rpc() hasta la primera lectura con from(). En la app
  // siempre hay una antes del latido; sin esta, la prueba pasaria sin probar nada.
  await supabaseCon(async () => Response.json([])).from("products_services").select("id");
});

beforeEach(() => {
  errores = [];
});

function supabaseCon(fetchFalso: typeof fetch) {
  return createClient("https://sintetico.supabase.invalid", "llave-anonima-sintetica", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: fetchFalso },
  });
}

/** Una peticion que no contesta hasta que la cortan, como la de un navegador. */
const queEspera: typeof fetch = (_url, init) =>
  new Promise((_responder, fallar) => {
    init?.signal?.addEventListener("abort", () => fallar(init.signal?.reason), { once: true });
  });

test("cancelar el latido no llega a Sentry, y quien lo pidio sigue viendo el error", async () => {
  const solicitud = new AbortController();
  const latido = supabaseCon(queEspera).rpc("actualizar_presencia_panel", { p_orden: 1 }).abortSignal(solicitud.signal);
  setTimeout(() => solicitud.abort(), 5);
  const { error } = await latido;
  assert.match(error?.message ?? "", /^AbortError: /);
  await Sentry.flush(2_000);
  assert.deepEqual(errores, []);
});

test("lo que si es un fallo se sigue reportando: tiempo agotado, red y rechazo de la base", async () => {
  await supabaseCon(queEspera).from("products_services").select("id").abortSignal(AbortSignal.timeout(5));
  await supabaseCon(async () => { throw new TypeError("Failed to fetch"); }).from("products_services").select("id");
  await supabaseCon(async () => Response.json({ code: "42501", message: "permission denied" }, { status: 403 })).from("products_services").select("id");
  await Sentry.flush(2_000);
  // Sentry no garantiza el orden en que entrega los eventos.
  assert.deepEqual(errores.map((mensaje) => mensaje.split(":")[0]).sort(), ["TimeoutError", "TypeError", "permission denied"]);
});
