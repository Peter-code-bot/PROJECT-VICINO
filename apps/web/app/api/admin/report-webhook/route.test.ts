import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal } from "../../../../lib/pruebas/cargar-real";

type RouteModule = typeof import("./route");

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

async function cargarWebhook(emails: unknown[]) {
  return cargarReal<RouteModule>("app/api/admin/report-webhook/route.ts", {
    stubs: {
      "@sentry/nextjs": { captureMessage: () => {}, captureException: () => {} },
      "@/lib/rate-limit": {
        reportIpRateLimit: null,
        getClientIp: () => "192.0.2.1",
        check: async () => ({ success: true }),
      },
      "@/lib/email/resend": {
        escapeHtml: (s: string | null | undefined) => s ?? "",
        sendAdminEmail: async (args: unknown) => {
          emails.push(args);
          return { sent: true };
        },
      },
    },
  });
}

test("devuelve 500 (nunca 200) si falta SUPABASE_WEBHOOK_SECRET", async (t) => {
  t.mock.method(console, "error", () => {});
  const emails: unknown[] = [];
  await conEntorno({ SUPABASE_WEBHOOK_SECRET: undefined }, async () => {
    const route = await cargarWebhook(emails);
    const res = await route.POST(
      new Request("https://vicinomarket.test/api/admin/report-webhook", {
        method: "POST",
        body: JSON.stringify({ type: "INSERT", table: "reports", record: {} }),
      }),
    );
    assert.equal(res.status, 500);
    assert.equal(emails.length, 0);
  });
});

test("rechaza con 401 secretos invalidos o de distinta longitud y valida payload con Zod", async () => {
  const emails: unknown[] = [];
  await conEntorno({ SUPABASE_WEBHOOK_SECRET: "secreto-webhook-prueba" }, async () => {
    const route = await cargarWebhook(emails);

    const resShort = await route.POST(
      new Request("https://vicinomarket.test/api/admin/report-webhook", {
        method: "POST",
        headers: { "x-webhook-secret": "x" },
        body: "{}",
      }),
    );
    assert.equal(resShort.status, 401);

    const resBadPayload = await route.POST(
      new Request("https://vicinomarket.test/api/admin/report-webhook", {
        method: "POST",
        headers: { "x-webhook-secret": "secreto-webhook-prueba" },
        body: JSON.stringify({
          type: "INSERT",
          table: "reports",
          record: { id: "r1", target_type: "invalido" },
        }),
      }),
    );
    assert.equal(resBadPayload.status, 400);
    assert.equal(emails.length, 0);

    const resOk = await route.POST(
      new Request("https://vicinomarket.test/api/admin/report-webhook", {
        method: "POST",
        headers: { "x-webhook-secret": "secreto-webhook-prueba" },
        body: JSON.stringify({
          type: "INSERT",
          table: "reports",
          record: {
            id: "00000000-0000-4000-8000-000000000001",
            reporter_id: "00000000-0000-4000-8000-000000000002",
            target_type: "community_post",
            target_id: "00000000-0000-4000-8000-000000000003",
            reason: "spam",
            description: "Prueba",
            status: "pending",
            created_at: "2026-12-15T12:00:00Z",
          },
        }),
      }),
    );
    assert.equal(resOk.status, 200);
    assert.equal(emails.length, 1);
  });
});
