import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal } from "../pruebas/cargar-real";
import { CAMPAIGN_COOKIE } from "./contrato";

type Actions = typeof import("./actions");
const TOKEN = "11111111-1111-4111-8111-111111111111";
const CODE = "campaign_opaque_1";

async function fixture(options: { user?: boolean; cookie?: string; result?: unknown; error?: object; throwRpc?: boolean } = {}) {
  const calls: Array<{ name: string; args: unknown }> = [];
  const writes: Array<{ name: string; value: string; options: Record<string, unknown> }> = [];
  const deleted: string[] = [];
  let cookie = options.cookie;
  const actions = await cargarReal<Actions>("lib/atribucion/actions.ts", { stubs: {
    "next/headers": { cookies: async () => ({
      get: () => cookie ? { value: cookie } : undefined,
      set: (name: string, value: string, opts: Record<string, unknown>) => { cookie = value; writes.push({ name, value, options: opts }); },
      delete: (name: string) => { cookie = undefined; deleted.push(name); },
    }) },
    "@/lib/supabase/server": { createClient: async () => ({
      auth: { getUser: async () => ({ data: { user: options.user ? { id: TOKEN } : null } }) },
      rpc: async (name: string, args: unknown) => {
        calls.push({ name, args });
        if (options.throwRpc) throw new Error("synthetic transport failure");
        return { data: options.result, error: options.error ?? null };
      },
    }) },
    "@/lib/rate-limit": { writeRateLimit: null, enforce: async () => ({ ok: true }) },
  } });
  return { actions, calls, writes, deleted };
}

test("disabled attribution never checks auth, creates nonce, or claims", async () => {
  const before = process.env.VICINO_BEHAVIOR_ATTRIBUTION_ENABLED;
  try {
    delete process.env.VICINO_BEHAVIOR_ATTRIBUTION_ENABLED;
    const f = await fixture({ user: true, cookie: TOKEN });
    await f.actions.rememberCampaign(CODE); await f.actions.claimCampaign();
    assert.deepEqual(f.calls, []); assert.deepEqual(f.writes, []); assert.deepEqual(f.deleted, []);
  } finally { if (before === undefined) delete process.env.VICINO_BEHAVIOR_ATTRIBUTION_ENABLED; else process.env.VICINO_BEHAVIOR_ATTRIBUTION_ENABLED = before; }
});

test("server preserves first candidate and skips logged-in capture; invalid code stays unknown", async () => {
  const before = process.env.VICINO_BEHAVIOR_ATTRIBUTION_ENABLED;
  process.env.VICINO_BEHAVIOR_ATTRIBUTION_ENABLED = "true";
  try {
    for (const options of [{ cookie: TOKEN }, { user: true }]) {
      const f = await fixture(options); await f.actions.rememberCampaign(CODE);
      assert.deepEqual(f.calls, []); assert.deepEqual(f.writes, []);
    }
    const f = await fixture(); await f.actions.rememberCampaign("person@example.test");
    assert.deepEqual(f.calls, []);
  } finally { if (before === undefined) delete process.env.VICINO_BEHAVIOR_ATTRIBUTION_ENABLED; else process.env.VICINO_BEHAVIOR_ATTRIBUTION_ENABLED = before; }
});

test("only server catalog ACK writes HttpOnly bounded cookie without code, URL, or auth payload", async () => {
  const before = process.env.VICINO_BEHAVIOR_ATTRIBUTION_ENABLED;
  process.env.VICINO_BEHAVIOR_ATTRIBUTION_ENABLED = "true";
  try {
    const f = await fixture({ result: { token: TOKEN, vence_en: new Date(Date.now() + 86400000).toISOString() } });
    await f.actions.rememberCampaign(CODE);
    assert.deepEqual(f.calls, [{ name: "preparar_origen_alta", args: { p_codigo: CODE } }]);
    assert.equal(f.writes.length, 1); const saved = f.writes[0]; assert.ok(saved); assert.equal(saved.name, CAMPAIGN_COOKIE);
    assert.equal(saved.value, TOKEN); assert.equal(saved.options.httpOnly, true);
    assert.equal(saved.options.sameSite, "lax");
    assert.ok(Number(saved.options.maxAge) <= 604800);
    const unknown = await fixture({ result: { token: null, vence_en: null } });
    await unknown.actions.rememberCampaign(CODE); assert.deepEqual(unknown.writes, []);
  } finally { if (before === undefined) delete process.env.VICINO_BEHAVIOR_ATTRIBUTION_ENABLED; else process.env.VICINO_BEHAVIOR_ATTRIBUTION_ENABLED = before; }
});

test("email/OAuth callback claim requires verified server session; SQL decides existing account/expiry", async () => {
  const before = process.env.VICINO_BEHAVIOR_ATTRIBUTION_ENABLED;
  process.env.VICINO_BEHAVIOR_ATTRIBUTION_ENABLED = "true";
  try {
    const guest = await fixture({ cookie: TOKEN }); await guest.actions.claimCampaign(); assert.deepEqual(guest.calls, []);
    const absent = await fixture({ user: true }); await absent.actions.claimCampaign(); assert.deepEqual(absent.calls, []);
    for (const estado of ["registrado", "repetido", "desconocido", "pendiente", "desactivado"]) {
      const f = await fixture({ user: true, cookie: TOKEN, result: { estado, registrado: estado === "registrado" } });
      await f.actions.claimCampaign();
      assert.deepEqual(f.calls, [{ name: "registrar_origen_alta", args: { p_token: TOKEN } }]);
      assert.equal(f.deleted.length, ["registrado", "repetido", "desconocido"].includes(estado) ? 1 : 0);
    }
    for (const options of [{ throwRpc: true }, { error: { code: "synthetic" } }]) {
      const f = await fixture({ user: true, cookie: TOKEN, ...options }); await f.actions.claimCampaign(); assert.deepEqual(f.deleted, []);
    }
  } finally { if (before === undefined) delete process.env.VICINO_BEHAVIOR_ATTRIBUTION_ENABLED; else process.env.VICINO_BEHAVIOR_ATTRIBUTION_ENABLED = before; }
});

test("chat GET/prefetch returns entry without creating conversation or purchase intent", async () => {
  let writes = 0;
  const page = await cargarReal<{ default: (props: unknown) => Promise<unknown> }>("app/(marketplace)/chat/page.tsx", {
    aislarEntrada: { reales: [] },
    stubs: {
      "next/navigation": { redirect: () => { throw new Error("unexpected redirect"); } },
      "@sentry/nextjs": {},
      "@/lib/supabase/server": { createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: TOKEN } } }) }, rpc: () => { writes += 1; } }) },
      "./actions": { iniciarConversacion: () => { writes += 1; } },
    },
  });
  const entry = await page.default({ searchParams: Promise.resolve({ seller: TOKEN, product: TOKEN, intent: "buy", k: TOKEN }) });
  assert.ok(entry); assert.equal(writes, 0);
  const changed = await page.default({ searchParams: Promise.resolve({ seller: TOKEN, product: "22222222-2222-4222-8222-222222222222", intent: "buy", k: TOKEN }) });
  assert.notEqual((entry as { key: string }).key, (changed as { key: string }).key);
  const again = await page.default({ searchParams: Promise.resolve({ seller: TOKEN, product: TOKEN, intent: "buy", k: TOKEN }) });
  assert.equal((entry as { key: string }).key, (again as { key: string }).key);
  assert.equal(writes, 0);
});

test("chat detail preserves explicit listing A when the shared header is B, in both participant roles", async () => {
  const buyer = "22222222-2222-4222-8222-222222222222";
  const seller = "33333333-3333-4333-8333-333333333333";
  const header = "44444444-4444-4444-8444-444444444444";
  const before = process.env.VICINO_BEHAVIOR_ATTRIBUTION_ENABLED;
  process.env.VICINO_BEHAVIOR_ATTRIBUTION_ENABLED = "true";
  try {
    for (const current of [buyer, seller]) {
      const other = current === buyer ? seller : buyer;
      const filters: Array<[string, unknown]> = [];
      const page = await cargarReal<{ default: (input: unknown) => Promise<{ props: { inquiryProduct: { id: string; titulo: string }; product: { id: string } } }> }>("app/(marketplace)/chat/[id]/page.tsx", {
        aislarEntrada: { reales: ["@/lib/atribucion/contrato", "@/lib/chat/cargar-chat"] },
        stubs: {
          "next/navigation": { redirect: () => assert.fail("unexpected redirect"), notFound: () => assert.fail("unexpected notFound") },
          "@/lib/supabase/server": { createClient: async () => ({
            auth: { getUser: async () => ({ data: { user: { id: current } } }) },
            from: (table: string) => ({
              select: (columns: string) => {
                const query = {
                  eq: (field: string, value: unknown) => { if (columns === "id, titulo") filters.push([field, value]); return query; },
                  in: () => query, order: () => query, limit: () => query,
                  then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(resolve),
                  maybeSingle: async () => ({ data: { id: TOKEN, titulo: "Consulta A" }, error: null }),
                  single: async () => {
                    assert.equal(table, "chats");
                    return { data: { comprador_id: buyer, vendedor_id: seller, ultimo_producto: { id: header }, producto_revision: 2 }, error: null };
                  },
                };
                return query;
              },
            }),
          }) },
        },
      });
      const result = await page.default({ params: Promise.resolve({ id: TOKEN }), searchParams: Promise.resolve({ consultaProducto: TOKEN }) });
      assert.deepEqual(filters, [["id", TOKEN], ["creador_id", other], ["estatus", "disponible"], ["is_hidden", false]]);
      assert.deepEqual(result.props.product, { id: header });
      assert.deepEqual(result.props.inquiryProduct, { id: TOKEN, titulo: "Consulta A" });
    }
  } finally { if (before === undefined) delete process.env.VICINO_BEHAVIOR_ATTRIBUTION_ENABLED; else process.env.VICINO_BEHAVIOR_ATTRIBUTION_ENABLED = before; }
});

test("human message carries atomic immutable context; unavailable analytics still delivers once", async () => {
  const before = process.env.VICINO_BEHAVIOR_ATTRIBUTION_ENABLED;
  process.env.VICINO_BEHAVIOR_ATTRIBUTION_ENABLED = "true";
  try {
    for (const mode of ["ready", "error", "throw", "disabled"] as const) {
      const inserts: Array<Record<string, unknown>> = [];
      const calls: string[] = [];
      const actions = await cargarReal<typeof import("../../app/(marketplace)/chat/actions")>("app/(marketplace)/chat/actions.ts", {
        // sendMessage delega el insert y las metricas en el nucleo de enviar.
        aislarEntrada: { reales: ["@vicino/shared", "@/lib/atribucion/contrato", "@/lib/chat/nucleos/enviar", "@/lib/chat/quitar-etiquetas"] },
        stubs: {
          "@sentry/nextjs": {},
          "@/lib/rate-limit": { writeRateLimit: null, enforce: async () => ({ ok: true }) },
          "@/lib/supabase/server": { createClient: async () => ({
            auth: { getUser: async () => ({ data: { user: { id: TOKEN } } }) },
            rpc: async (name: string) => {
              calls.push(name);
              if (mode === "throw") throw new Error("synthetic analytics outage");
              return { data: mode === "ready" ? { estado: "listo", contexto_id: TOKEN } : { estado: "desactivado", contexto_id: null }, error: mode === "error" ? { code: "synthetic" } : null };
            },
            from: () => ({ insert: (payload: Record<string, unknown>) => { inserts.push(payload); return { select: () => ({ single: async () => ({ data: { id: TOKEN }, error: null }) }) }; } }),
          }) },
        },
      });
      const result = await actions.sendMessage(TOKEN, "Texto sintético", [], TOKEN);
      assert.equal(result.success, true);
      assert.equal(inserts.length, 1); const sent = inserts[0]; assert.ok(sent); assert.deepEqual(calls, ["crear_contexto_consulta_metricas"]);
      assert.equal(sent.metricas_contexto_id, mode === "ready" ? TOKEN : undefined);
      assert.equal("ultimo_producto_id" in sent, false);
      assert.equal("metricas_respuesta_a" in sent, false);
      const response = await actions.sendMessage(TOKEN, "Respuesta sintética", [], "44444444-4444-4444-8444-444444444444", TOKEN);
      assert.equal(response.success, true);
      assert.equal(inserts.length, 2);
      const replied = inserts[1]; assert.ok(replied);
      assert.equal(replied.metricas_respuesta_a, TOKEN);
      assert.equal("metricas_contexto_id" in replied, false);
      assert.deepEqual(calls, ["crear_contexto_consulta_metricas"]); // Reply is one atomic INSERT.
      delete process.env.VICINO_BEHAVIOR_ATTRIBUTION_ENABLED;
      await actions.sendMessage(TOKEN, "Sin migración activa", [], TOKEN, TOKEN);
      const disabled = inserts[2]; assert.ok(disabled);
      assert.equal("metricas_respuesta_a" in disabled, false);
      assert.equal("metricas_contexto_id" in disabled, false);
      process.env.VICINO_BEHAVIOR_ATTRIBUTION_ENABLED = "true";
    }
  } finally { if (before === undefined) delete process.env.VICINO_BEHAVIOR_ATTRIBUTION_ENABLED; else process.env.VICINO_BEHAVIOR_ATTRIBUTION_ENABLED = before; }
});

test("appointment notices survive a missing analytics column without retrying other failures", async () => {
  for (const error of [null, { code: "PGRST204", message: "Column es_aviso_automatico is missing" },
    { code: "PGRST204", message: "Another column is missing" }]) {
    const marcas: unknown[] = [];
    const actions = await cargarReal<typeof import("../../app/(marketplace)/chat/actions")>("app/(marketplace)/chat/actions.ts", {
      // El aviso de cita pasa por el nucleo de enviar (lib/chat/nucleos/enviar.ts).
      aislarEntrada: { reales: ["@vicino/shared", "@/lib/chat/nucleos/enviar", "@/lib/chat/quitar-etiquetas"] },
      stubs: {
        "@sentry/nextjs": { captureException: () => undefined },
        "@/lib/rate-limit": { enforce: async () => ({ ok: true }) },
        "@/lib/supabase/server": { createClient: async () => ({
          auth: { getUser: async () => ({ data: { user: { id: TOKEN } } }) },
          rpc: async () => ({ data: TOKEN, error: null }),
          from: () => ({ insert: (payload: Record<string, unknown>) => {
            marcas.push(payload.es_aviso_automatico);
            const errorActual = marcas.length === 1 ? error : null;
            return { select: () => ({ single: async () => ({ data: errorActual ? null : { id: TOKEN }, error: errorActual }) }) };
          } }),
        }) },
      },
    });
    const respuesta = await actions.avisarCitaEnChat({ sellerId: "22222222-2222-4222-8222-222222222222",
      productId: "33333333-3333-4333-8333-333333333333", tituloProducto: "Prueba", fecha: "2026-12-15", hora: "10:00" });
    if (error?.message === "Another column is missing") {
      assert.deepEqual(respuesta, { error: "No se pudo enviar el mensaje. Intenta de nuevo." });
      assert.deepEqual(marcas, [true]);
    } else {
      assert.ok("success" in respuesta && respuesta.success);
      assert.deepEqual(marcas, error ? [true, undefined] : [true]);
    }
  }
});
