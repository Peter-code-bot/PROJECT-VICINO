import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { cargarReal } from "../pruebas/cargar-real";
import { crearSupabaseFalso, type Fila } from "../pruebas/supabase-falso";

type ModuloClave = typeof import("./clave-de-seguridad");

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

test("comparacion SHA-256 rechaza claves de distinta longitud y escribe audit_log", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const buena = randomBytes(24).toString("base64url");
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: { id: "admin-1" },
    tablas: { audit_log: [] },
  });

  await conEntorno(
    {
      ADMIN_SECURITY_PASSWORD: buena,
      VERCEL_ENV: "preview",
      UPSTASH_REDIS_REST_URL: undefined,
      UPSTASH_REDIS_REST_TOKEN: undefined,
    },
    async () => {
      const mod = await cargarReal<ModuloClave>("lib/admin/clave-de-seguridad.ts", {
        stubs: { "@sentry/nextjs": { captureMessage: () => {}, captureException: () => {} } },
      });

      const r1 = await mod.comprobarClaveDeSeguridad("admin-1", "corta", {
        supabase: cliente as never,
        accion: "suspend_user",
      });
      assert.deepEqual(r1, { ok: false, error: "Clave de seguridad incorrecta." });

      const r2 = await mod.comprobarClaveDeSeguridad("admin-1", buena + "-extra-largo", {
        supabase: cliente as never,
        accion: "suspend_user",
      });
      assert.deepEqual(r2, { ok: false, error: "Clave de seguridad incorrecta." });

      const rOk = await mod.comprobarClaveDeSeguridad("admin-1", buena, {
        supabase: cliente as never,
        accion: "suspend_user",
      });
      assert.deepEqual(rOk, { ok: true });
    },
  );

  const inserts = peticiones.filter((p) => p.recurso === "audit_log" && p.metodo === "POST");
  assert.equal(inserts.length, 2);
  for (const ins of inserts) {
    const cuerpo = ins.cuerpo as Fila;
    assert.equal(cuerpo.action, "admin_security_key_failed");
    assert.deepEqual(cuerpo.metadata, { attempted_action: "suspend_user" });
  }
  assert.equal(warn.mock.callCount(), 2);
});

test("conteo persistente de audit_log bloquea al llegar a 10 intentos aunque cambie el isolate", async (t) => {
  t.mock.method(console, "warn", () => {});
  const buena = randomBytes(24).toString("base64url");
  const { cliente } = crearSupabaseFalso({
    usuario: { id: "admin-1" },
    tablas: {
      audit_log: Array.from({ length: 10 }, (_, i) => ({ id: `row-${i}` })),
    },
  });

  await conEntorno(
    {
      ADMIN_SECURITY_PASSWORD: buena,
      VERCEL_ENV: "preview",
      UPSTASH_REDIS_REST_URL: undefined,
      UPSTASH_REDIS_REST_TOKEN: undefined,
    },
    async () => {
      const mod = await cargarReal<ModuloClave>("lib/admin/clave-de-seguridad.ts", {
        stubs: { "@sentry/nextjs": { captureMessage: () => {}, captureException: () => {} } },
      });
      const r = await mod.comprobarClaveDeSeguridad("admin-1", buena, {
        supabase: cliente as never,
        accion: "assign_role",
      });
      assert.equal(r.ok, false);
      if (!r.ok) assert.match(r.error, /Demasiados intentos/);
    },
  );
});

test("en produccion, si no se pueden contar los intentos, ni la clave buena pasa", async (t) => {
  t.mock.method(console, "warn", () => {});
  const buena = randomBytes(24).toString("base64url");
  const probar = async (entorno: string, status: number) => {
    const avisos: unknown[] = [];
    const { cliente } = crearSupabaseFalso({
      usuario: { id: "admin-1" },
      errores: { audit_log: { status, body: { code: "PGRST205", message: "fallo sintetico", details: null, hint: null } } },
    });
    const mod = await cargarReal<ModuloClave>("lib/admin/clave-de-seguridad.ts", {
      stubs: {
        "@sentry/nextjs": { captureMessage: () => {}, captureException: (error: unknown) => { avisos.push(error); } },
        "@/lib/rate-limit": { enforce: async () => ({ ok: true }), adminSecurityRateLimit: null },
      },
    });
    const respuestas: unknown[] = [];
    await conEntorno({ ADMIN_SECURITY_PASSWORD: buena, VERCEL_ENV: entorno }, async () => {
      respuestas.push(await mod.comprobarClaveDeSeguridad("admin-1", buena, { supabase: cliente as never, accion: "assign_role" }));
    });
    return { respuesta: respuestas[0], avisos };
  };
  for (const status of [404, 500]) {
    const { respuesta, avisos } = await probar("production", status);
    assert.deepEqual(respuesta, {
      ok: false,
      error: "No pudimos verificar el historial de intentos de seguridad. Intenta de nuevo en unos minutos.",
    }, String(status));
    assert.equal(avisos.length, 1, "queda en Sentry");
  }
  // Fuera de produccion no se exige: una base de prueba puede no tener la bitacora.
  assert.deepEqual((await probar("preview", 404)).respuesta, { ok: true });
});

test("en produccion sin Upstash admin-seguridad falla cerrado (fail-closed)", async (t) => {
  t.mock.method(console, "warn", () => {});
  t.mock.method(console, "error", () => {});
  const buena = randomBytes(24).toString("base64url");

  await conEntorno(
    {
      ADMIN_SECURITY_PASSWORD: buena,
      VERCEL_ENV: "production",
      UPSTASH_REDIS_REST_URL: undefined,
      UPSTASH_REDIS_REST_TOKEN: undefined,
    },
    async () => {
      const mod = await cargarReal<ModuloClave>("lib/admin/clave-de-seguridad.ts", {
        stubs: { "@sentry/nextjs": { captureMessage: () => {}, captureException: () => {} } },
      });
      const r = await mod.comprobarClaveDeSeguridad("admin-1", buena, { accion: "assign_role" });
      assert.equal(r.ok, false);
      if (!r.ok) assert.match(r.error, /límite de seguridad/i);
    },
  );
});
