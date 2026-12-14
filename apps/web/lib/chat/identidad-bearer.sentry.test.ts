/**
 * identidad-bearer + Sentry: lo inesperado que no es un error de Auth (una
 * respuesta sin cuenta, por ejemplo) sigue dando 503 y ademas se reporta, solo
 * con etiquetas: la ruta y la clase del error. Sin `extra`, sin token y sin
 * id de cuenta. Lo que GoTrue contesta como error (red, 5xx, 429) y la
 * credencial rechazada no se reportan: ya tienen su status.
 *
 * Se carga el archivo real con Sentry cambiado por un espia (cargarReal).
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import { cargarReal, sentryEspia } from "../pruebas/cargar-real";
import type { identidadBearer as IdentidadBearer } from "./identidad-bearer";

const SUPABASE = "https://supabase.sintetico.invalid";
const ANON = "anon-sintetica";
const B = "00000000-0000-4000-8000-00000000000b";
/** Con forma de JWT y sinteticos. */
const TOKEN = "cabecera-sintetica.carga-de-b.firma-de-b";

async function cargar() {
  const sentry = sentryEspia();
  const modulo = await cargarReal<{ identidadBearer: typeof IdentidadBearer }>("lib/chat/identidad-bearer.ts", {
    stubs: { "@sentry/nextjs": sentry },
  });
  return { identidadBearer: modulo.identidadBearer, sentry };
}

/** Nombre, mensaje y pila del error y de cada `cause` encadenada, como los manda Sentry. */
function textoDelError(error: unknown): string {
  const partes: string[] = [];
  const vistos = new Set<unknown>();
  for (let actual = error; actual instanceof Error && !vistos.has(actual); actual = actual.cause) {
    vistos.add(actual);
    partes.push(actual.name, actual.message, actual.stack ?? "");
  }
  return partes.join(" ");
}

/** Un crearCliente real sobre un GoTrue falso. */
function conGoTrue(responder: () => Response) {
  return (token: string): SupabaseClient<Database> =>
    createClient<Database>(SUPABASE, ANON, {
      global: { headers: { Authorization: `Bearer ${token}` }, fetch: async () => responder() },
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
}

test("una respuesta sin cuenta da 503 y se reporta con la ruta y la clase del error, nada mas", async () => {
  const casos: Array<[string, () => Response]> = [
    // auth-js lanza un TypeError al leer null.user: no es un AuthError.
    ["200 con null", () => Response.json(null)],
  ];
  for (const [nombre, responder] of casos) {
    const { identidadBearer, sentry } = await cargar();

    assert.deepEqual(await identidadBearer(TOKEN, conGoTrue(responder)), { ok: false, status: 503 }, nombre);

    assert.equal(sentry.captureException.llamadas.length, 1, nombre);
    const [error, opciones] = sentry.captureException.llamadas[0]!;
    assert.ok(error instanceof Error, nombre);
    assert.deepEqual(opciones, { tags: { ruta: "chat-como", clase: error.name } }, nombre);
    assert.deepEqual(Object.keys(opciones ?? {}), ["tags"], `${nombre}: sin extra ni contexts`);
    // El evento entero: la excepcion (mensaje y pila) y las opciones. En esta
    // ruta real el error es un TypeError de auth-js que no nombra el token.
    // Y su cadena de `cause`, que la integracion de errores enlazados de Sentry tambien manda.
    const evento = `${textoDelError(error)} ${JSON.stringify(opciones)}`;
    assert.ok(!evento.includes(TOKEN), `${nombre}: sin token en el reporte`);
    assert.ok(!evento.includes(B), `${nombre}: sin id de cuenta en el reporte`);
    assert.deepEqual(sentry.captureMessage.llamadas, [], nombre);
  }
});

test("el cliente que lanza al verificar tambien da 503 y se reporta con su clase", async () => {
  class FalloRaro extends Error {}
  const { identidadBearer, sentry } = await cargar();
  const crearCliente = (): SupabaseClient<Database> => {
    throw new FalloRaro(`config rota con ${TOKEN} y ${B}`);
  };
  // crearCliente fuera del try lanza: es el contrato (configuracion rota), no cambia.
  await assert.rejects(identidadBearer(TOKEN, crearCliente), FalloRaro);
  assert.equal(sentry.captureException.llamadas.length, 0, "quien llama lo reporta");

  const clienteQueLanza = {
    auth: {
      getUser: async () => {
        throw new FalloRaro(`no es un AuthError: ${TOKEN} ${B}`);
      },
    },
  } as unknown as SupabaseClient<Database>;
  assert.deepEqual(await identidadBearer(TOKEN, () => clienteQueLanza), { ok: false, status: 503 });
  assert.deepEqual(sentry.captureException.llamadas.map(([, opciones]) => opciones), [
    // `FalloRaro` no fija su `name`: la clase puede salir minificada del build,
    // asi que la etiqueta no la usa y dice «Error» (ver el test de la clase).
    { tags: { ruta: "chat-como", clase: "Error" } },
  ]);
  // La excepcion pasa a Sentry tal cual, como manda el contrato: lo que dice su
  // mensaje es de quien la lanzo. Aqui un error ajeno SI nombra el token, y
  // las etiquetas siguen sin llevarlo: lo que este test fija es lo segundo.
  const [error] = sentry.captureException.llamadas[0]!;
  assert.ok(error instanceof FalloRaro);
  assert.ok(!JSON.stringify(sentry.captureException.llamadas.map(([, opciones]) => opciones)).includes(TOKEN));
});

test("un valor lanzado que no es un Error se reporta con la clase tipo, sin su contenido", async () => {
  const { identidadBearer, sentry } = await cargar();
  const clienteQueLanza = {
    auth: {
      getUser: async () => {
        throw `texto suelto con ${TOKEN}`;
      },
    },
  } as unknown as SupabaseClient<Database>;
  assert.deepEqual(await identidadBearer(TOKEN, () => clienteQueLanza), { ok: false, status: 503 });
  assert.equal(sentry.captureException.llamadas.length, 1);
  const [, opciones] = sentry.captureException.llamadas[0]!;
  assert.deepEqual(opciones, { tags: { ruta: "chat-como", clase: "string" } });
});

test("la etiqueta clase usa el `name` del error y no el de su constructor, que el build del servidor puede minificar", async () => {
  // Una clase propia minificada: su constructor se llama «a» pero su `name` sigue siendo «Error».
  const Minificada = class a extends Error {};
  // Una clase propia que fija su `name`, como AuthError de auth-js: ese es estable.
  class ConNombre extends Error {
    constructor() {
      super("x");
      this.name = "ConNombre";
    }
  }
  const casos: Array<[string, unknown, string]> = [
    ["builtin", new TypeError("x"), "TypeError"],
    ["clase propia minificada", new Minificada("x"), "Error"],
    ["clase propia con name", new ConNombre(), "ConNombre"],
    ["objeto sin ser Error", { message: "x" }, "Object"],
    ["texto", "x", "string"],
  ];
  for (const [nombre, lanzado, clase] of casos) {
    const { identidadBearer, sentry } = await cargar();
    const cliente = {
      auth: {
        getUser: async () => {
          throw lanzado;
        },
      },
    } as unknown as SupabaseClient<Database>;
    assert.deepEqual(await identidadBearer(TOKEN, () => cliente), { ok: false, status: 503 }, nombre);
    assert.deepEqual(sentry.captureException.llamadas.map(([, opciones]) => opciones), [{ tags: { ruta: "chat-como", clase } }], nombre);
  }
});

test("un Sentry que lanza no cambia el 503: reportar nunca rompe la respuesta", async () => {
  const modulo = await cargarReal<{ identidadBearer: typeof IdentidadBearer }>("lib/chat/identidad-bearer.ts", {
    stubs: {
      "@sentry/nextjs": {
        captureException: () => {
          throw new Error("el SDK fallo");
        },
      },
    },
  });
  assert.deepEqual(await modulo.identidadBearer(TOKEN, conGoTrue(() => Response.json(null))), { ok: false, status: 503 });
});

test("la rama de error de GoTrue no se reporta: 401, 5xx, 429 y un tope siguen igual", async () => {
  const casos: Array<[string, () => Response, 401 | 503]> = [
    ["401", () => Response.json({ code: "no_authorization", message: "x" }, { status: 401, headers: { "x-supabase-api-version": "2024-01-01" } }), 401],
    ["500", () => Response.json({ code: "unexpected_failure", message: "x" }, { status: 500, headers: { "x-supabase-api-version": "2024-01-01" } }), 503],
    ["429", () => Response.json({ code: "over_request_rate_limit", message: "x" }, { status: 429, headers: { "x-supabase-api-version": "2024-01-01" } }), 503],
  ];
  for (const [nombre, responder, status] of casos) {
    const { identidadBearer, sentry } = await cargar();
    assert.deepEqual(await identidadBearer(TOKEN, conGoTrue(responder)), { ok: false, status }, nombre);
    assert.deepEqual(sentry.captureException.llamadas, [], nombre);
  }
});

test("una cuenta con id valido sigue dando ok y no reporta nada", async () => {
  const { identidadBearer, sentry } = await cargar();
  const identidad = await identidadBearer(TOKEN, conGoTrue(() => Response.json({ id: B, aud: "authenticated" })));
  assert.equal(identidad.ok, true);
  assert.deepEqual(sentry.captureException.llamadas, []);
});
