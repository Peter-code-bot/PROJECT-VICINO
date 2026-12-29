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

type LimitFalso = (id: string, opciones?: { rate?: number }) => Promise<{ success: boolean }>;

/** El modulo real con la clave puesta y, si se pide, un Upstash falso. */
async function conClave(fn: (mod: ModuloClave, buena: string) => Promise<void>, limit?: LimitFalso) {
  const buena = randomBytes(24).toString("base64url");
  const upstash = limit && {
    "@/lib/rate-limit": {
      adminSecurityRateLimit: { limit },
      enforce: async (limitador: { limit: LimitFalso }, id: string) =>
        (await limitador.limit(id)).success ? { ok: true } : { ok: false, error: "Demasiadas solicitudes." },
    },
  };
  await conEntorno(
    {
      ADMIN_SECURITY_PASSWORD: buena,
      VERCEL_ENV: "preview",
      UPSTASH_REDIS_REST_URL: undefined,
      UPSTASH_REDIS_REST_TOKEN: undefined,
    },
    async () => {
      const mod = await cargarReal<ModuloClave>("lib/admin/clave-de-seguridad.ts", {
        stubs: { "@sentry/nextjs": { captureMessage: () => {}, captureException: () => {} }, ...upstash },
      });
      await fn(mod, buena);
    },
  );
}

test("acertar la clave no gasta intentos: once seguidas pasan", async () => {
  await conClave(async (mod, buena) => {
    for (let vez = 1; vez <= 11; vez++) {
      assert.deepEqual(await mod.comprobarClaveDeSeguridad("admin-1", buena), { ok: true }, `vez ${vez}`);
    }
  });
});

test("los fallos cuentan aunque se acierte entre medias, y al decimo se cierra tambien para la buena", async (t) => {
  t.mock.method(console, "warn", () => {});
  await conClave(async (mod, buena) => {
    for (let fallo = 1; fallo <= 10; fallo++) {
      const r = await mod.comprobarClaveDeSeguridad("admin-1", "incorrecta");
      assert.deepEqual(r, { ok: false, error: "Clave de seguridad incorrecta." }, `fallo ${fallo}`);
      if (fallo < 10) assert.equal((await mod.comprobarClaveDeSeguridad("admin-1", buena)).ok, true);
    }
    for (const clave of ["incorrecta", buena]) {
      const r = await mod.comprobarClaveDeSeguridad("admin-1", clave);
      assert.equal(r.ok, false);
      if (!r.ok) assert.match(r.error, /Demasiados intentos/);
    }
    assert.equal((await mod.comprobarClaveDeSeguridad("admin-2", buena)).ok, true, "otra cuenta no hereda el bloqueo");
  });
});

test("veinticinco pruebas a la vez: solo diez llegan a compararse", async (t) => {
  t.mock.method(console, "warn", () => {});
  await conClave(async (mod) => {
    const respuestas = await Promise.all(
      Array.from({ length: 25 }, () => mod.comprobarClaveDeSeguridad("admin-1", "incorrecta")),
    );
    const comparadas = respuestas.filter((r) => !r.ok && r.error === "Clave de seguridad incorrecta.");
    assert.equal(comparadas.length, 10);
    assert.equal(respuestas.filter((r) => r.ok).length, 0);
  });
});

test("los fallos guardados se cuentan en una ventana cerrada: los ultimos quince minutos", async () => {
  const { cliente, peticiones } = crearSupabaseFalso({ usuario: { id: "admin-1" }, tablas: { audit_log: [] } });
  await conClave(async (mod, buena) => {
    const ahora = Date.now();
    const r = await mod.comprobarClaveDeSeguridad("admin-1", buena, { supabase: cliente as never });
    assert.deepEqual(r, { ok: true });
    const conteo = peticiones.find((p) => p.recurso === "audit_log");
    const limites = new URL(conteo?.url ?? "").searchParams.getAll("created_at");
    const minutos = limites.map((l) => [l.slice(0, 3), Math.round((Date.parse(l.slice(4)) - ahora) / 60_000)]);
    assert.deepEqual(minutos, [["gte", -15], ["lte", 1]]);
  });
});

test("en Upstash se devuelve el intento al acertar, y solo al acertar", async (t) => {
  t.mock.method(console, "warn", () => {});
  const llamadas: Array<[string, { rate?: number } | undefined]> = [];
  const limit: LimitFalso = async (id, opciones) => {
    llamadas.push([id, opciones]);
    return { success: true };
  };
  await conClave(async (mod, buena) => {
    assert.equal((await mod.comprobarClaveDeSeguridad("admin-1", "incorrecta")).ok, false);
    assert.deepEqual(llamadas, [["admin-seguridad:admin-1", undefined]]);
    llamadas.length = 0;
    assert.equal((await mod.comprobarClaveDeSeguridad("admin-1", buena)).ok, true);
    assert.deepEqual(llamadas, [
      ["admin-seguridad:admin-1", undefined],
      ["admin-seguridad:admin-1", { rate: -1 }],
    ]);
  }, limit);
});

test("si Upstash no puede devolver el intento, la clave correcta sigue valiendo", async (t) => {
  t.mock.method(console, "warn", () => {});
  const limit: LimitFalso = async (_id, opciones) => {
    if (opciones?.rate) throw new Error("Redis no responde");
    return { success: true };
  };
  await conClave(async (mod, buena) => {
    assert.deepEqual(await mod.comprobarClaveDeSeguridad("admin-1", buena), { ok: true });
  }, limit);
});
