/**
 * La sesión se cerró en otro teléfono y este se entera en el proxy, que la borra y manda a entrar. Se vigila que lo deje
 * dicho, y solo entonces: ni a quien no tenía cuenta, ni a quien salió aquí, ni cuando Auth no contestó.
 *
 * Supabase es el de verdad, con una red que contesta: es él quien decide borrar la sesión, y lo hace al preguntar por ella.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { NextRequest } from "next/server";
import { cargarReal } from "../pruebas/cargar-real";

const ANA = { id: "00000000-0000-4000-8000-000000000001", aud: "authenticated", app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" };
const enUnaHora = Math.floor(Date.now() / 1000) + 3600;
const SESION = `sb-supabase-falso-auth-token=base64-${Buffer.from(JSON.stringify({
  access_token: "acceso", refresh_token: "refresco", token_type: "bearer", expires_in: 3600, expires_at: enUnaHora, user: ANA,
})).toString("base64url")}`;
const DOCUMENTOS = {
  confirmed: true,
  documents: [
    { documento: "terminos", version: "1.1", confirmada: true },
    { documento: "aviso", version: "2.3", confirmada: true },
  ],
};
const CERRADA = () => Response.json({ code: 403, error_code: "session_not_found", msg: "Session from session_id claim in JWT does not exist" }, { status: 403 });
const ABIERTA = () => Response.json(ANA);
const CAIDO = () => Response.json({ msg: "sin conexion" }, { status: 503 });

/** Lo que contesta el proxy a esa petición, y las cookies que deja puestas. */
async function pedir(ruta: string, cookie: string, auth: () => Response) {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase-falso.invalid";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-de-prueba";
  const { updateSession } = await cargarReal<{ updateSession: (peticion: NextRequest) => Promise<Response> }>("lib/supabase/middleware.ts", {
    stubs: { "../actividad/marcar-visto": { marcarVistoHoy: () => {} } },
    globales: { fetch: async (url: RequestInfo | URL) => (new URL(String(url)).pathname === "/auth/v1/user" ? auth() : Response.json(DOCUMENTOS)) },
  });
  const respuesta = await updateSession(new NextRequest(`https://sintetico.invalid${ruta}`, { headers: { cookie } }));
  const puestas = respuesta.headers.getSetCookie();
  return {
    status: respuesta.status,
    location: respuesta.headers.get("location"),
    cierre: puestas.find((una) => una.startsWith("vicino_cierre=")),
    borraLaSesion: puestas.some((una) => /^sb-supabase-falso-auth-token=;/.test(una)),
  };
}

test("se cerró en otro teléfono: la borra, manda a entrar y lo deja dicho", async () => {
  const { status, location, cierre, borraLaSesion } = await pedir("/chat", SESION, CERRADA);
  assert.deepEqual([status, location, borraLaSesion], [307, "https://sintetico.invalid/login?next=%2Fchat", true]);
  assert.match(cierre ?? "", /^vicino_cierre=fuera; Path=\/;.* Max-Age=600;.* Secure; SameSite=lax$/);
});

test("si quien se entera es una pantalla que se ve sin cuenta, también: después ya no queda rastro", async () => {
  const { status, cierre, borraLaSesion } = await pedir("/", SESION, CERRADA);
  assert.deepEqual([status, borraLaSesion], [200, true]);
  assert.match(cierre ?? "", /^vicino_cierre=fuera;/);
});

test("a quien llega sin cuenta no se le dice nada", async () => {
  for (const cookie of ["", "vicino_radius=5", "sb-supabase-falso-auth-token-code-verifier=abc", "sb-supabase-falso-auth-token="]) {
    const { status, cierre } = await pedir("/chat", cookie, CERRADA);
    assert.deepEqual([status, cierre], [307, undefined], cookie);
  }
});

test("quien cerró su sesión en este teléfono tampoco: lo que venía en camino no lo cambia", async () => {
  const { location, cierre } = await pedir("/chat", `${SESION}; vicino_cierre=aqui`, CERRADA);
  assert.deepEqual([location, cierre], ["https://sintetico.invalid/login?next=%2Fchat", undefined]);
});

test("con la sesión abierta, o si Auth no contesta, no se da por cerrada", async () => {
  assert.deepEqual(await pedir("/chat", SESION, ABIERTA), { status: 200, location: null, cierre: undefined, borraLaSesion: false });
  const caido = await pedir("/chat", SESION, CAIDO);
  assert.deepEqual([caido.status, caido.cierre, caido.borraLaSesion], [503, undefined, false]);
});
