/**
 * identidad-bearer: el token sale solo de Authorization, nunca de la cookie, y
 * getUser(token) decide de quien es. supabase-js de verdad sobre un GoTrue
 * falso; nada sale a la red.
 *
 * La clasificacion sigue a la de auth-js 2.99.3 en signOut
 * (GoTrueClient.js:1764-1766): credencial rechazada (401, 403, 404 o la sesion
 * que ya no existe) da 401; lo demas (red, 5xx, 429, otro 4xx o algo que lanza)
 * es Auth caido y da 503.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import { identidadBearer, tokenBearer } from "./identidad-bearer";

const SUPABASE = "https://supabase.sintetico.invalid";
const ANON = "anon-sintetica";
const B = "00000000-0000-4000-8000-00000000000b";
/** Tres partes base64url, con la forma de un JWT. Sinteticos. */
const TOKEN = "cabecera-sintetica.carga-de-b.firma-de-b";
const TOKEN_A = "cabecera-sintetica.carga-de-a.firma-de-a";

const USUARIO_B = { id: B, aud: "authenticated", role: "authenticated", email: "b@sintetico.invalid" };

interface PeticionAuth {
  metodo: string;
  ruta: string;
  autorizacion: string | null;
  apikey: string | null;
  cookie: string | null;
}

/** Un crearCliente que arma el cliente real con un GoTrue falso detras. */
function goTrueFalso(responder: () => Response | Promise<Response>) {
  const peticiones: PeticionAuth[] = [];
  const tokens: string[] = [];
  const clientes: SupabaseClient<Database>[] = [];
  const crearCliente = (token: string): SupabaseClient<Database> => {
    tokens.push(token);
    const transporte: typeof fetch = async (entrada, init) => {
      const url = new URL(entrada instanceof Request ? entrada.url : String(entrada));
      const cabeceras = new Headers(init?.headers);
      peticiones.push({
        metodo: init?.method ?? "GET",
        ruta: url.pathname,
        autorizacion: cabeceras.get("authorization"),
        apikey: cabeceras.get("apikey"),
        cookie: cabeceras.get("cookie"),
      });
      return responder();
    };
    const cliente = createClient<Database>(SUPABASE, ANON, {
      global: { headers: { Authorization: `Bearer ${token}` }, fetch: transporte },
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    clientes.push(cliente);
    return cliente;
  };
  return { crearCliente, peticiones, tokens, clientes };
}

/** Un error de GoTrue como lo manda hoy: `code` y la cabecera de version de la API. */
function errorGoTrue(status: number, code: string): Response {
  return Response.json(
    { code, message: "sintetico" },
    { status, headers: { "x-supabase-api-version": "2024-01-01" } },
  );
}

/** El formato de antes de 2024-01-01: `error_code` y sin cabecera de version. */
function errorGoTrueViejo(status: number, codigo: string): Response {
  return Response.json({ error_code: codigo, msg: "sintetico" }, { status });
}

/** Lo unico que la identidad puede haber pedido: GET /auth/v1/user con el token. */
function soloGetUser(peticiones: PeticionAuth[]): void {
  assert.deepEqual(peticiones, [
    { metodo: "GET", ruta: "/auth/v1/user", autorizacion: `Bearer ${TOKEN}`, apikey: ANON, cookie: null },
  ]);
}

test("tokenBearer: sin encabezado, «Basic x», «bearer x» y dos partes dan null", () => {
  const casos: Array<[string, Record<string, string>]> = [
    ["sin encabezado", {}],
    ["Basic x", { authorization: "Basic x" }],
    ["bearer x", { authorization: "bearer x" }],
    ["dos partes", { authorization: "Bearer aaa.bbb" }],
    ["bearer en minusculas con un token valido", { authorization: `bearer ${TOKEN}` }],
    ["cuatro partes", { authorization: `Bearer ${TOKEN}.ddd` }],
    ["una parte vacia", { authorization: "Bearer aaa..ccc" }],
    ["un caracter fuera de base64url", { authorization: "Bearer aaa.b+b.ccc" }],
    ["dos espacios", { authorization: `Bearer  ${TOKEN}` }],
    ["Bearer solo", { authorization: "Bearer" }],
    ["vacio", { authorization: "" }],
  ];
  for (const [nombre, cabeceras] of casos) {
    assert.equal(tokenBearer(new Headers(cabeceras)), null, nombre);
  }
  assert.equal(tokenBearer(new Headers({ authorization: `Bearer ${TOKEN}` })), TOKEN);
});

test("tokenBearer: una cookie presente no cambia nada", () => {
  const cookie = `sb-sintetico-auth-token=base64-${TOKEN_A}; authorization=Bearer ${TOKEN_A}`;
  assert.equal(tokenBearer(new Headers({ cookie })), null, "la cookie sola no da token");
  assert.equal(
    tokenBearer(new Headers({ cookie, authorization: `Bearer ${TOKEN}` })),
    TOKEN,
    "con cookie y Authorization manda Authorization",
  );
});

test("identidadBearer: getUser con el token da su cuenta y el mismo cliente", async () => {
  const goTrue = goTrueFalso(() => Response.json(USUARIO_B));
  const identidad = await identidadBearer(TOKEN, goTrue.crearCliente);
  assert.deepEqual(goTrue.tokens, [TOKEN]);
  soloGetUser(goTrue.peticiones);
  assert.equal(identidad.ok, true);
  if (!identidad.ok) return;
  assert.equal(identidad.userId, B);
  assert.equal(identidad.supabase, goTrue.clientes[0], "el cliente que verifico es el que se devuelve");
});

test("identidadBearer: getUser con 401 o 403 da 401; tambien 404 y la sesion revocada", async () => {
  const casos: Array<[string, () => Response]> = [
    ["401", () => errorGoTrue(401, "no_authorization")],
    ["403 vencido", () => errorGoTrue(403, "bad_jwt")],
    ["404 cuenta borrada", () => errorGoTrue(404, "user_not_found")],
    // session_not_found llega como AuthSessionMissingError con status 400 (lib/fetch.js:50).
    ["sesion revocada", () => errorGoTrue(403, "session_not_found")],
    ["sesion revocada, formato viejo", () => errorGoTrueViejo(403, "session_not_found")],
    ["403 formato viejo", () => errorGoTrueViejo(403, "bad_jwt")],
  ];
  for (const [nombre, responder] of casos) {
    const goTrue = goTrueFalso(responder);
    assert.deepEqual(await identidadBearer(TOKEN, goTrue.crearCliente), { ok: false, status: 401 }, nombre);
    soloGetUser(goTrue.peticiones);
  }
});

test("identidadBearer: un error de red da 503, y el log no lleva el token", async (t) => {
  const errores = t.mock.method(console, "error", () => undefined);
  const fallos: Array<[string, () => never]> = [
    ["fetch failed", () => { throw new TypeError("fetch failed"); }],
    ["tope", () => { throw new DOMException("VICINO_READ_TIMEOUT", "TimeoutError"); }],
  ];
  for (const [nombre, fallar] of fallos) {
    const goTrue = goTrueFalso(fallar);
    assert.deepEqual(await identidadBearer(TOKEN, goTrue.crearCliente), { ok: false, status: 503 }, nombre);
    soloGetUser(goTrue.peticiones);
  }
  const registrado = JSON.stringify(
    errores.mock.calls.map((llamada) =>
      llamada.arguments.map((argumento) =>
        argumento instanceof Error ? `${argumento.name}: ${argumento.message}` : argumento,
      ),
    ),
  );
  assert.ok(!registrado.includes(TOKEN), "auth-js registra el error de red sin el token");
});

test("identidadBearer: 5xx, 429, otro 4xx o una respuesta sin cuenta dan 503", async () => {
  const casos: Array<[string, () => Response]> = [
    ["500", () => errorGoTrue(500, "unexpected_failure")],
    ["502", () => errorGoTrue(502, "unexpected_failure")],
    ["503", () => errorGoTrue(503, "unexpected_failure")],
    ["504", () => errorGoTrue(504, "unexpected_failure")],
    ["429", () => errorGoTrue(429, "over_request_rate_limit")],
    ["408", () => errorGoTrue(408, "request_timeout")],
    ["400", () => errorGoTrue(400, "validation_failed")],
    ["200 sin JSON", () => new Response("no es json", { status: 200 })],
    // auth-js lanza un TypeError al leer null.user: no es un AuthError.
    ["200 con null", () => Response.json(null)],
    ["200 sin id", () => Response.json({})],
    ["200 con un id que no es uuid", () => Response.json({ ...USUARIO_B, id: "no-es-uuid" })],
  ];
  for (const [nombre, responder] of casos) {
    const goTrue = goTrueFalso(responder);
    assert.deepEqual(await identidadBearer(TOKEN, goTrue.crearCliente), { ok: false, status: 503 }, nombre);
    soloGetUser(goTrue.peticiones);
  }
});
