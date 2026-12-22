/**
 * Resolver una disputa pide ser admin y, con el interruptor prendido, tener el
 * segundo factor en la sesion.
 * Que la base pida lo mismo si se llama directo a resolve_dispute_admin lo
 * prueba scripts/test-segundo-factor-acciones-sql.ts.
 *
 *   cd apps/web && node --import tsx --test app/admin/disputes/actions.test.ts
 */
import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type RespuestaFalsa } from "../../../lib/pruebas/supabase-falso";

type Acciones = typeof import("./actions");

const DISPUTA = "00000000-0000-4000-8000-000000000033";
const DATOS = { disputeId: DISPUTA, decision: "resolved_buyer", nota: "Entregó otra cosa distinta." };
const PIDE_SEGUNDO_FACTOR = /^Esta acción pide tu segundo factor\./;

interface Opciones {
  invitado?: boolean;
  sinRol?: boolean;
  /** Nivel de la sesion; con segundo factor si no se dice otra cosa. */
  aal?: string;
  /** Lo que contesta el interruptor; prendido si no se dice otra cosa. */
  exige?: RespuestaFalsa;
  respuesta?: RespuestaFalsa;
}

const PRENDIDO: RespuestaFalsa = { status: 200, body: true };

async function cargar({ invitado, sinRol, aal = "aal2", exige = PRENDIDO, respuesta = { status: 200, body: null } }: Opciones = {}) {
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: invitado ? null : { id: "00000000-0000-4000-8000-000000000001" },
    tablas: { user_roles: sinRol ? [] : [{ role: "admin" }] },
    rpc: { resolve_dispute_admin: () => respuesta, segundo_factor_exigido: () => exige },
  });
  const mfa = { getAuthenticatorAssuranceLevel: async () => ({ data: { currentLevel: aal }, error: null }) };
  const cuotas: string[] = [];
  const sentry = sentryEspia();
  const { resolveDispute } = await cargarReal<Acciones>("app/admin/disputes/actions.ts", {
    stubs: {
      "@sentry/nextjs": sentry,
      "@/lib/revalidate-session": { revalidatePath: async () => {} },
      "@/lib/supabase/server": { createClient: async () => ({ ...cliente, auth: { ...cliente.auth, mfa } }) },
      "@/lib/rate-limit": {
        writeRateLimit: null,
        enforce: async (_limitador: unknown, id: string) => {
          cuotas.push(id);
          return { ok: true };
        },
      },
    },
  });
  return { resolveDispute, cuotas, sentry, rpc: () => peticiones.filter((p) => p.recurso === "rpc/resolve_dispute_admin") };
}

test("un admin con segundo factor resuelve la disputa", async () => {
  const { resolveDispute, rpc } = await cargar();
  assert.deepEqual(await resolveDispute(DATOS), { success: true });
  assert.deepEqual(
    rpc().map((p) => p.cuerpo),
    [{ p_dispute_id: DISPUTA, p_decision: "resolved_buyer", p_nota: DATOS.nota }],
  );
});

test("un admin sin segundo factor no la resuelve ni gasta cuota", async () => {
  const { resolveDispute, rpc, cuotas } = await cargar({ aal: "aal1" });
  for (const decision of ["resolved_buyer", "resolved_seller", "closed"]) {
    assert.match((await resolveDispute({ ...DATOS, decision })).error ?? "", PIDE_SEGUNDO_FACTOR, decision);
  }
  assert.equal(rpc().length, 0);
  assert.deepEqual(cuotas, []);
});

test("con el interruptor apagado, o antes de la migracion, un admin sin segundo factor la resuelve como siempre", async () => {
  for (const exige of [
    { status: 200, body: false },
    { status: 404, body: { code: "PGRST202", message: "Could not find the function" } },
  ]) {
    const { resolveDispute, rpc } = await cargar({ aal: "aal1", exige });
    assert.deepEqual(await resolveDispute(DATOS), { success: true });
    assert.equal(rpc().length, 1);
  }
});

test("si no se puede leer el interruptor, no la resuelve y pide reintentar", async () => {
  const { resolveDispute, rpc } = await cargar({ aal: "aal1", exige: { status: 500, body: { code: "XX000", message: "detalle interno" } } });
  assert.match((await resolveDispute(DATOS)).error ?? "", /Inténtalo de nuevo/);
  assert.equal(rpc().length, 0);
});

test("sin sesion o sin rol la respuesta es la de siempre, aunque haya segundo factor", async () => {
  for (const caso of [{ invitado: true }, { sinRol: true }]) {
    const { resolveDispute, rpc } = await cargar(caso);
    assert.deepEqual(await resolveDispute(DATOS), { error: "No autorizado" });
    assert.equal(rpc().length, 0);
  }
});

test("si es la base la que pide el segundo factor, se explica y no se cuenta como fallo", async () => {
  const { resolveDispute, sentry } = await cargar({
    respuesta: {
      status: 403,
      body: { code: "42501", message: "Esta accion pide el segundo factor.", hint: "segundo_factor" },
    },
  });
  assert.match((await resolveDispute(DATOS)).error ?? "", PIDE_SEGUNDO_FACTOR);
  assert.equal(sentry.captureException.llamadas.length, 0);
});

test("los demas errores de la base siguen igual y van a Sentry", async () => {
  for (const [message, esperado] of [
    ["dispute not found or already resolved", "Esta disputa ya se resolvió o ya no existe. Recarga la página."],
    ["forbidden: admin role required", "No autorizado"],
    ["detalle interno", "No se pudo resolver la disputa. Intenta de nuevo."],
  ]) {
    const { resolveDispute, sentry } = await cargar({ respuesta: { status: 400, body: { code: "P0001", message } } });
    assert.deepEqual(await resolveDispute(DATOS), { error: esperado });
    assert.equal(sentry.captureException.llamadas.length, 1, message);
  }
});

// ---------------------------------------------- con el cliente real de Supabase

const ADMIN = "00000000-0000-4000-8000-000000000001";

/** Un token con la forma de los de Supabase. La firma la comprueba Auth, que aqui es el fetch de abajo. */
function tokenCon(datos: object): string {
  const partes = [{ alg: "HS256", typ: "JWT" }, { sub: ADMIN, role: "authenticated", ...datos }];
  return [...partes.map((parte) => Buffer.from(JSON.stringify(parte)).toString("base64url")), "firma-de-prueba"].join(".");
}

/**
 * resolveDispute con el createClient de la app: la sesion llega en la cookie,
 * Auth dice si reconoce el token y el nivel sale de ese mismo token. La cuenta
 * tiene un factor verificado en todos los casos: lo que cuenta es la sesion.
 */
async function resolverConCookie(t: test.TestContext, token: string, { reconocido = true } = {}) {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase-falso.invalid";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-de-prueba";
  const usuario = { id: ADMIN, aud: "authenticated", factors: [{ id: "f", factor_type: "totp", status: "verified" }] };
  const sesion = {
    access_token: token,
    refresh_token: "renovar",
    token_type: "bearer",
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: usuario,
  };
  const cookie = {
    name: "sb-supabase-falso-auth-token",
    value: `base64-${Buffer.from(JSON.stringify(sesion)).toString("base64url")}`,
  };
  const contestar = (status: number, cuerpo: unknown) =>
    new Response(JSON.stringify(cuerpo), { status, headers: { "Content-Type": "application/json" } });
  const pedidas: string[] = [];
  t.mock.method(globalThis, "fetch", async (entrada: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(entrada instanceof Request ? entrada.url : String(entrada));
    pedidas.push(pathname);
    assert.equal(new Headers(init?.headers).get("Authorization"), `Bearer ${token}`, pathname);
    if (pathname === "/auth/v1/user") {
      return reconocido ? contestar(200, usuario) : contestar(403, { code: 403, error_code: "bad_jwt", msg: "invalid JWT" });
    }
    if (pathname === "/rest/v1/rpc/segundo_factor_exigido") return contestar(200, true);
    return contestar(200, pathname === "/rest/v1/user_roles" ? [{ role: "admin" }] : null);
  });

  const { resolveDispute } = await cargarReal<Acciones>("app/admin/disputes/actions.ts", {
    stubs: {
      "@sentry/nextjs": sentryEspia(),
      "@/lib/revalidate-session": { revalidatePath: async () => {} },
      "next/headers": { cookies: async () => ({ getAll: () => [cookie], set: () => {} }) },
      "@/lib/rate-limit": { writeRateLimit: null, enforce: async () => ({ ok: true }) },
    },
  });
  const respuesta = await resolveDispute(DATOS);
  assert.ok(pedidas.includes("/auth/v1/user"), "el token se valida con Auth");
  return { respuesta, resolvio: pedidas.includes("/rest/v1/rpc/resolve_dispute_admin") };
}

// Sin este caso, un rechazo por otro motivo daria por buenos los de abajo.
test("cookie real: una sesion aal2 resuelve la disputa", async (t) => {
  assert.deepEqual(await resolverConCookie(t, tokenCon({ aal: "aal2" })), {
    respuesta: { success: true },
    resolvio: true,
  });
});

for (const [caso, datos] of [
  ["aal1, aunque la cuenta tenga un factor verificado", { aal: "aal1" }],
  ["un token que no dice su nivel", {}],
] as const) {
  test(`cookie real: se rechaza ${caso}`, async (t) => {
    const { respuesta, resolvio } = await resolverConCookie(t, tokenCon(datos));
    assert.match(respuesta.error ?? "", PIDE_SEGUNDO_FACTOR);
    assert.equal(resolvio, false);
  });
}

test("cookie real: un token que dice aal2 pero que Auth no reconoce no pasa", async (t) => {
  assert.deepEqual(await resolverConCookie(t, tokenCon({ aal: "aal2" }), { reconocido: false }), {
    respuesta: { error: "No autorizado" },
    resolvio: false,
  });
});
