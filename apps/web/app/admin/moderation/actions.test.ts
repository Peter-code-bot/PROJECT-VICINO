import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { createClient } from "@supabase/supabase-js";
import { cargarReal, sentryEspia } from "../../../lib/pruebas/cargar-real";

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
  /** Lo que contesta el limite de escrituras cuando ya no queda cupo. */
  sinCupo?: string;
  /** Las filas que devuelve critical_reports al guardar el aviso. */
  avisos?: Array<{ id: string }>;
  /** La denuncia ya la habian registrado. */
  yaRegistrado?: boolean;
  /** El reporte que se lee antes de ocultar; con null, la lectura falla. */
  reportes?: Array<{ target_type: string }> | null;
}) {
  const rpcCalls: Array<{ name: string; cuerpo: unknown }> = [];
  const escrituras: Array<{ metodo: string; recurso: string; id: string | null; cuerpo: unknown }> = [];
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
    if (metodo !== "GET") {
      escrituras.push({ metodo, recurso, id: url.searchParams.get("id"), cuerpo });
      // Como PostgREST: sin .select() una escritura no devuelve filas.
      if (!new Headers(init?.headers).get("Prefer")?.includes("return=representation")) {
        return new Response(null, { status: 204 });
      }
    }
    if (recurso === "reports") {
      // Hay reportes de otras cosas: quien no pida el suyo por id recibe el de un producto.
      const { reportes = [{ target_type: "listing" }] } = url.searchParams.get("id") ? options : { reportes: undefined };
      return new Response(JSON.stringify(reportes ?? { code: "57014", message: "se agoto el tiempo" }), {
        status: reportes ? 200 : 500,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (recurso === "critical_reports" && options.yaRegistrado) {
      const responder = (status: number, body: unknown) =>
        new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
      if (metodo === "GET") return responder(200, [{ authority_notified_at: "2026-12-20T10:00:00+00:00" }]);
      // La base no deja cambiar la fecha: solo sirve pedir las que no la tienen.
      return url.searchParams.get("authority_notified_at") === "is.null"
        ? responder(200, [])
        : responder(400, { code: "P0001", message: "authority_notified_at is immutable once recorded" });
    }
    const filas = recurso === "critical_reports" && metodo !== "GET" ? (options.avisos ?? []) : [];
    return new Response(JSON.stringify(filas), { status: 200, headers: { "Content-Type": "application/json" } });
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

  const sentry = sentryEspia();
  const mod = await cargarReal<ModerationActions>("app/admin/moderation/actions.ts", {
    stubs: {
      "@sentry/nextjs": sentry,
      "@/lib/revalidate-session": { revalidatePath: async () => {} },
      "@/lib/supabase/server": { createClient: async () => supabaseFalso },
      "@/lib/rate-limit": {
        writeRateLimit: null,
        adminSecurityRateLimit: null,
        enforce: async () => (options.sinCupo ? { ok: false, error: options.sinCupo } : { ok: true }),
      },
    },
  });

  return { mod, rpcCalls, escrituras, sentry };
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

test("el aviso a la autoridad guarda folio, nota y fecha; su fila de la bitacora la escribe la base", async (t) => {
  t.mock.method(console, "warn", () => {});
  const id = "00000000-0000-4000-8000-000000000066";
  const clave = randomBytes(20).toString("base64url");

  await conEntorno({ ADMIN_SECURITY_PASSWORD: clave, VERCEL_ENV: "preview" }, async () => {
    const guardado = await cargarAcciones({ roles: [{ role: "admin" }], avisos: [{ id }] });
    assert.deepEqual(await guardado.mod.markAuthorityNotified(id, "FOLIO-DE-PRUEBA", "Por telefono", clave), {
      success: true,
    });
    assert.deepEqual(guardado.escrituras.map(({ metodo, recurso, id: cual }) => [metodo, recurso, cual]), [
      ["PATCH", "critical_reports", `eq.${id}`],
    ]);
    const { authority_notified_at: fecha, ...resto } = guardado.escrituras[0]?.cuerpo as Record<string, string>;
    assert.ok(Math.abs(Date.now() - Date.parse(fecha ?? "")) < 60_000);
    assert.deepEqual(resto, { authority_notification_reference: "FOLIO-DE-PRUEBA", notes: "Por telefono" });

    const ninguno = await cargarAcciones({ roles: [{ role: "admin" }], avisos: [] });
    assert.deepEqual(await ninguno.mod.markAuthorityNotified(id, "FOLIO-DE-PRUEBA", undefined, clave), {
      error: "El elemento no existe o ya fue procesado.",
    });

    // Otra persona del equipo la registro primero, o la respuesta de antes se perdio.
    const segunda = await cargarAcciones({ roles: [{ role: "admin" }], yaRegistrado: true });
    assert.deepEqual(await segunda.mod.markAuthorityNotified(id, "OTRO-FOLIO", undefined, clave), {
      error: "Esta denuncia ya estaba registrada. No se cambió nada.",
      yaResuelto: true,
    });
    assert.equal(segunda.sentry.captureException.llamadas.length, 0, "no es un fallo");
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
  assert.deepEqual(rpcCalls, [
    {
      name: "moderate_resolve_report_atomic",
      cuerpo: { p_report_id: reportId, p_status: "resolved", p_hide_target: true, p_notes: "Spam" },
    },
  ]);
});

test("resolver el reporte de una cuenta no la suspende: eso se hace aparte y pide la clave", async () => {
  const reportId = "00000000-0000-4000-8000-000000000077";
  const { mod, rpcCalls } = await cargarAcciones({ roles: [{ role: "admin" }], reportes: [{ target_type: "user" }] });
  assert.deepEqual(await mod.resolveReport(reportId, { hideTarget: true }), {
    error: "Una cuenta se suspende con «Suspender autor», que pide la clave de seguridad.",
  });
  assert.equal(rpcCalls.length, 0);

  assert.deepEqual(await mod.resolveReport(reportId), { success: true }, "cerrarlo sin tocar la cuenta sigue igual");
  assert.equal((rpcCalls[0]?.cuerpo as { p_hide_target?: boolean }).p_hide_target, false);
});

test("si no se sabe qué se reportó, no se oculta nada", async () => {
  const reportId = "00000000-0000-4000-8000-000000000077";
  for (const [reportes, error, avisa] of [
    [[], "El elemento no existe o ya fue procesado.", 0],
    [null, "No se pudo resolver el reporte.", 1],
  ] as const) {
    const { mod, rpcCalls, sentry } = await cargarAcciones({ roles: [{ role: "admin" }], reportes: reportes && [...reportes] });
    assert.deepEqual(await mod.resolveReport(reportId, { hideTarget: true }), { error });
    assert.equal(rpcCalls.length, 0);
    assert.equal(sentry.captureException.llamadas.length, avisa);
  }
});

test("quien modera oculta o restaura cada contenido por su tipo y su id", async () => {
  const id = "00000000-0000-4000-8000-000000000088";
  for (const [accion, tipo, oculto] of [
    ["unhideListing", "product", false],
    ["unhideReview", "review", false],
    ["unhideMessage", "message", false],
    ["hideCommunityPost", "community_post", true],
    ["unhideCommunityPost", "community_post", false],
    ["unhideCommunityEvent", "community_event", false],
    ["unhideCommunity", "community", false],
  ] as const) {
    const moderador = await cargarAcciones({ roles: [{ role: "moderator" }] });
    assert.deepEqual(await moderador.mod[accion](id), { success: true }, accion);
    assert.deepEqual(
      moderador.rpcCalls,
      [
        {
          name: "moderate_set_content_hidden",
          cuerpo: { p_target_type: tipo, p_target_id: id, p_hidden: oculto },
        },
      ],
      accion,
    );

    assert.ok((await moderador.mod[accion]("no-es-uuid")).error, `${accion} valida el id`);
    assert.equal(moderador.rpcCalls.length, 1, `${accion} no llama con un id invalido`);

    const sinRol = await cargarAcciones({ roles: [] });
    assert.deepEqual(await sinRol.mod[accion](id), { error: "No autorizado" }, accion);
    assert.equal(sinRol.rpcCalls.length, 0, accion);

    const sinCupo = await cargarAcciones({ roles: [{ role: "moderator" }], sinCupo: "Demasiados cambios" });
    assert.deepEqual(await sinCupo.mod[accion](id), { error: "Demasiados cambios" }, accion);
    assert.equal(sinCupo.rpcCalls.length, 0, `${accion} respeta el limite de escrituras`);
  }
});

test("restaurar o cerrar lo reportado por seguridad infantil sin ser admin se explica y no cuenta como fallo", async () => {
  const id = "00000000-0000-4000-8000-000000000088";
  const { mod, sentry } = await cargarAcciones({
    roles: [{ role: "moderator" }],
    rpcHandler: () => ({ status: 403, body: { code: "42501", message: "forbidden: reportado por seguridad infantil" } }),
  });
  for (const respuesta of [
    await mod.unhideListing(id),
    await mod.resolveReport(id),
    await mod.dismissReport(id),
    await mod.restoreReport(id, true),
    await mod.dismissReportsForTarget("listing", id),
  ]) {
    assert.deepEqual(respuesta, { error: "Se reportó por seguridad infantil: lo decide un admin." });
  }
  assert.equal(sentry.captureException.llamadas.length, 0);
});

test("si otra persona del equipo ya lo resolvio, se dice y no cuenta como fallo", async () => {
  const id = "00000000-0000-4000-8000-000000000088";
  const { mod, sentry } = await cargarAcciones({
    roles: [{ role: "moderator" }],
    rpcHandler: () => ({ status: 409, body: { code: "PT409", message: "reporte ya decidido" } }),
  });
  for (const respuesta of [
    await mod.resolveReport(id, { hideTarget: true }),
    await mod.resolveReport(id),
    await mod.dismissReport(id),
    await mod.restoreReport(id, false),
    await mod.restoreReport(id, true),
  ]) {
    assert.deepEqual(respuesta, { error: "Este reporte ya estaba cerrado.", yaResuelto: true });
  }
  assert.equal(sentry.captureException.llamadas.length, 0);
});

test("restaurar desde un reporte manda el reporte, no el contenido, y si ademas se desestima", async () => {
  const id = "00000000-0000-4000-8000-000000000077";
  for (const desestimar of [false, true]) {
    const { mod, rpcCalls } = await cargarAcciones({ roles: [{ role: "moderator" }] });
    assert.deepEqual(await mod.restoreReport(id, desestimar), { success: true });
    assert.deepEqual(rpcCalls, [{ name: "moderate_restore_report_atomic", cuerpo: { p_report_id: id, p_dismiss: desestimar } }]);
    assert.ok((await mod.restoreReport("no-es-uuid", desestimar)).error);
    assert.equal(rpcCalls.length, 1);
  }
  const sinRol = await cargarAcciones({ roles: [] });
  assert.deepEqual(await sinRol.mod.restoreReport(id, true), { error: "No autorizado" });
  const sinCupo = await cargarAcciones({ roles: [{ role: "admin" }], sinCupo: "Demasiados cambios" });
  assert.deepEqual(await sinCupo.mod.restoreReport(id, true), { error: "Demasiados cambios" });
  assert.equal(sinRol.rpcCalls.length + sinCupo.rpcCalls.length, 0);
});

test("restaurar una publicacion que ya eliminaron se explica y no cuenta como fallo", async () => {
  const { mod, sentry } = await cargarAcciones({
    roles: [{ role: "admin" }],
    rpcHandler: () => ({
      status: 400,
      body: {
        code: "23514",
        message:
          'new row for relation "community_posts" violates check constraint "community_posts_eliminada_oculta"',
        details: "Failing row contains (texto de la publicacion).",
      },
    }),
  });
  assert.deepEqual(await mod.unhideCommunityPost("00000000-0000-4000-8000-000000000088"), {
    error:
      "Esta publicación ya se eliminó: se conserva oculta mientras se revisa el reporte y no se puede restaurar. Si lo desestimas, se borra del todo.",
  });
  assert.equal(sentry.captureException.llamadas.length, 0);
});

test("moderar lo propio se explica con su motivo y no cuenta como fallo del sistema", async () => {
  const id = "00000000-0000-4000-8000-000000000088";
  const propio = await cargarAcciones({
    roles: [{ role: "moderator" }],
    rpcHandler: () => ({ status: 403, body: { code: "42501", message: "forbidden: contenido propio" } }),
  });
  for (const respuesta of [
    await propio.mod.unhideReview(id),
    await propio.mod.unhideListing(id),
    await propio.mod.resolveReport(id, { hideTarget: true }),
    await propio.mod.dismissReport(id),
    await propio.mod.dismissReportsForTarget("listing", id),
  ]) {
    assert.deepEqual(respuesta, {
      error: "No puedes moderar tu propio contenido. Pídeselo a otra persona del equipo.",
    });
  }
  assert.equal(propio.rpcCalls.length, 5);
  assert.equal(propio.sentry.captureException.llamadas.length, 0);

  const sinPermiso = await cargarAcciones({
    roles: [{ role: "moderator" }],
    rpcHandler: () => ({ status: 403, body: { code: "42501", message: "forbidden: admin or moderator required" } }),
  });
  assert.deepEqual(await sinPermiso.mod.dismissReport(id), { error: "No autorizado" });
  assert.equal(sinPermiso.sentry.captureException.llamadas.length, 1);
});
