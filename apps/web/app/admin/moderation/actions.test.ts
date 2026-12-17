import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { createClient } from "@supabase/supabase-js";
import { cargarReal } from "../../../lib/pruebas/cargar-real";

type ModerationActions = typeof import("./actions");

async function conEntorno(valores: Record<string, string | undefined>, fn: () => Promise<void>) {
  const antes = Object.fromEntries(Object.keys(valores).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(valores)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    await fn();
  } finally {
    for (const [k, v] of Object.entries(antes)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

async function cargarAcciones(options: {
  roles: Array<{ role: string }>;
  usuario?: { id: string } | null;
  rpcHandler?: (name: string, cuerpo: unknown) => { status: number; body: unknown };
}) {
  const rpcCalls: Array<{ name: string; cuerpo: unknown }> = [];
  const fetchFalso: typeof fetch = async (entrada, init) => {
    const url = new URL(entrada instanceof Request ? entrada.url : String(entrada));
    const recurso = url.pathname.replace(/^\/rest\/v1\//, "");
    const cuerpo = typeof init?.body === "string" && init.body ? JSON.parse(init.body) : undefined;
    const metodo = (init?.method ?? "GET").toUpperCase();

    if (recurso.startsWith("rpc/")) {
      const name = recurso.slice(4);
      rpcCalls.push({ name, cuerpo });
      const res = options.rpcHandler ? options.rpcHandler(name, cuerpo) : { status: 200, body: null };
      return new Response(res.body === undefined ? null : JSON.stringify(res.body), {
        status: res.status,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (recurso === "user_roles") {
      const eqRole = url.searchParams.get("role");
      const filas =
        eqRole?.startsWith("eq.")
          ? options.roles.filter((r) => r.role === eqRole.slice(3))
          : options.roles;
      if (new Headers(init?.headers).get("Accept") === "application/vnd.pgrst.object+json") {
        return filas.length === 1
          ? new Response(JSON.stringify(filas[0]), { status: 200, headers: { "Content-Type": "application/json" } })
          : new Response(JSON.stringify({ code: "PGRST116", details: `found ${filas.length}` }), {
              status: 406,
              headers: { "Content-Type": "application/json" },
            });
      }
      return new Response(JSON.stringify(filas), { status: 200, headers: { "Content-Type": "application/json" } });
    }

    if (metodo === "HEAD") {
      return new Response(null, { status: 200, headers: { "Content-Range": "0-0/0" } });
    }
    return new Response(JSON.stringify([]), { status: 200, headers: { "Content-Type": "application/json" } });
  };

  const client = createClient("https://supabase-falso.invalid", "anon-prueba", {
    global: { fetch: fetchFalso },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const usuario = options.usuario === undefined ? { id: "00000000-0000-4000-8000-000000000001" } : options.usuario;

  const supabaseFalso = {
    from: client.from.bind(client),
    rpc: client.rpc.bind(client),
    auth: {
      getUser: async () =>
        usuario
          ? { data: { user: usuario }, error: null }
          : { data: { user: null }, error: new Error("Missing session") },
    },
  };

  const mod = await cargarReal<ModerationActions>("app/admin/moderation/actions.ts", {
    stubs: {
      "@sentry/nextjs": { captureMessage: () => {}, captureException: () => {} },
      "@/lib/revalidate-session": { revalidatePath: async () => {} },
      "@/lib/supabase/server": { createClient: async () => supabaseFalso },
      "@/lib/rate-limit": {
        writeRateLimit: null,
        adminSecurityRateLimit: null,
        enforce: async () => ({ ok: true }),
      },
    },
  });

  return { mod, rpcCalls };
}

test("suspendUser, unsuspendUser y markAuthorityNotified rechazan moderadores sin lanzar excepcion y exigen clave a admins", async (t) => {
  t.mock.method(console, "warn", () => {});
  const idValido = "00000000-0000-4000-8000-000000000099";
  const clave = randomBytes(20).toString("base64url");

  await conEntorno({ ADMIN_SECURITY_PASSWORD: clave, VERCEL_ENV: "preview" }, async () => {
    const modCtx = await cargarAcciones({ roles: [{ role: "moderator" }] });
    assert.deepEqual(await modCtx.mod.suspendUser(idValido, clave), {
      error: "Solo admin puede suspender usuarios",
    });
    assert.deepEqual(await modCtx.mod.unsuspendUser(idValido, clave), {
      error: "Solo admin puede restaurar usuarios",
    });
    assert.deepEqual(await modCtx.mod.markAuthorityNotified(idValido, "FGR-123", undefined, clave), {
      error: "Solo admin",
    });
    assert.equal(modCtx.rpcCalls.length, 0);

    const admCtx = await cargarAcciones({ roles: [{ role: "admin" }] });
    const badKey = await admCtx.mod.suspendUser(idValido, "incorrecta");
    assert.equal(badKey.error, "Clave de seguridad incorrecta.");
    assert.equal(admCtx.rpcCalls.length, 0);

    const okSuspend = await admCtx.mod.suspendUser(idValido, clave);
    assert.deepEqual(okSuspend, { success: true });
    assert.equal(admCtx.rpcCalls[0]?.name, "moderate_set_content_hidden");
  });
});

test("resolveReport usa RPC atomica, valida UUID con Zod y no filtra mensajes crudos de Postgres", async () => {
  const reportId = "00000000-0000-4000-8000-000000000077";
  const { mod, rpcCalls } = await cargarAcciones({
    roles: [{ role: "moderator" }],
    rpcHandler: () => ({ status: 400, body: { code: "22000", message: "detalle interno sensible sql" } }),
  });

  const invalid = await mod.resolveReport("no-es-uuid", { hideTarget: true });
  assert.ok(invalid.error);
  assert.equal(rpcCalls.length, 0);

  const errResp = await mod.resolveReport(reportId, { hideTarget: true, notes: "Spam" });
  assert.equal(errResp.error, "No se pudo resolver el reporte.");
  assert.ok(!errResp.error.includes("detalle interno sensible sql"));
  assert.equal(rpcCalls[0]?.name, "moderate_resolve_report_atomic");
});
