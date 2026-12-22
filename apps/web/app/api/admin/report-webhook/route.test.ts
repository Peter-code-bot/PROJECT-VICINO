import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal, sentryEspia } from "../../../../lib/pruebas/cargar-real";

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

type Correo = { subject: string; html: string; urgent?: boolean };

async function cargarWebhook(emails: unknown[], agotada?: string, sentry = sentryEspia(), sale = true) {
  return cargarReal<RouteModule>("app/api/admin/report-webhook/route.ts", {
    stubs: {
      "@sentry/nextjs": sentry,
      "@/lib/rate-limit": {
        reportIpRateLimit: null,
        getClientIp: () => "192.0.2.1",
        check: async (_limite: unknown, cuota: string) => ({ success: cuota !== agotada }),
      },
      "@/lib/email/resend": {
        escapeHtml: (s: string | null | undefined) => s ?? "",
        sendAdminEmail: async (args: unknown) => {
          emails.push(args);
          return sale ? { sent: true } : { sent: false, reason: "provider_error", detail: "prueba" };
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

/** Lo que manda la base al guardar un reporte. */
const avisoDe = (reason: string, target_type = "listing", otros: Record<string, unknown> = {}) =>
  new Request("https://vicinomarket.test/api/admin/report-webhook", {
    method: "POST",
    headers: { "x-webhook-secret": "secreto-webhook-prueba" },
    body: JSON.stringify({
      type: "INSERT",
      table: "reports",
      record: {
        id: "00000000-0000-4000-8000-000000000001",
        reporter_id: "00000000-0000-4000-8000-000000000002",
        target_type,
        target_id: "00000000-0000-4000-8000-000000000003",
        reason,
        description: null,
        status: "pending",
        created_at: "2026-12-22T12:00:00Z",
        ...otros,
      },
    }),
  });

test("ningun correo dice quien reporto: eso se ve en el panel", async () => {
  const emails: Correo[] = [];
  await conEntorno({ SUPABASE_WEBHOOK_SECRET: "secreto-webhook-prueba" }, async () => {
    const route = await cargarWebhook(emails);
    await route.POST(avisoDe("child_safety"));
    // El sexto de los demas motivos sale como rafaga.
    for (let i = 0; i < 6; i++) await route.POST(avisoDe("spam"));
  });
  const tipos = emails.map(({ subject }) => /CRÍTICO|Nuevo reporte|Ráfaga/.exec(subject)?.[0]);
  assert.deepEqual(tipos, ["CRÍTICO", ...Array<string>(5).fill("Nuevo reporte"), "Ráfaga"]);
  for (const { subject, html } of emails) {
    assert.doesNotMatch(`${subject} ${html}`, /00000000-0000-4000-8000-000000000002|Reporter/);
    assert.match(html, /00000000-0000-4000-8000-000000000003/, "lo reportado si va, para poder buscarlo");
  }
});

test("un aviso que no trae quien reporto tambien se manda", async () => {
  await conEntorno({ SUPABASE_WEBHOOK_SECRET: "secreto-webhook-prueba" }, async () => {
    for (const reporter_id of [null, undefined]) {
      const emails: Correo[] = [];
      const route = await cargarWebhook(emails);
      assert.equal((await route.POST(avisoDe("child_safety", "listing", { reporter_id }))).status, 200);
      assert.equal(emails.length, 1);
    }
  });
});

test("los correos de seguridad infantil llevan su propia cuota: los demas no se la gastan", async () => {
  await conEntorno({ SUPABASE_WEBHOOK_SECRET: "secreto-webhook-prueba" }, async () => {
    for (const [agotada, sale, espera] of [
      ["webhook:192.0.2.1", "child_safety", "spam"],
      ["webhook-urgente:192.0.2.1", "spam", "child_safety"],
    ] as const) {
      const emails: Correo[] = [];
      const route = await cargarWebhook(emails, agotada);

      const mandado = await route.POST(avisoDe(sale));
      assert.equal(mandado.status, 200, agotada);
      assert.deepEqual(emails.map((e) => e.urgent ?? false), [sale === "child_safety"]);

      const frenado = await route.POST(avisoDe(espera));
      assert.equal(frenado.status, 429, agotada);
      assert.equal(frenado.headers.get("Retry-After"), "60");
      assert.equal(emails.length, 1);
    }
  });
});

test("el correo urgente pide comprobar si el contenido ya se oculto, no lo da por hecho", async () => {
  const emails: Correo[] = [];
  await conEntorno({ SUPABASE_WEBHOOK_SECRET: "secreto-webhook-prueba" }, async () => {
    const route = await cargarWebhook(emails);
    for (const tipo of ["listing", "user"]) await route.POST(avisoDe("child_safety", tipo));
  });
  assert.equal(emails.length, 2);
  for (const { html } of emails) {
    assert.doesNotMatch(html, /auto-ocultado/);
    assert.match(html, /Comprueba en el panel si ya está oculto/);
  }
});

test("un correo urgente que no sale se avisa en Sentry con el id del reporte, sea cual sea la causa", async () => {
  await conEntorno({ SUPABASE_WEBHOOK_SECRET: "secreto-webhook-prueba" }, async () => {
    for (const [cuotaAgotada, sale, estado, causa] of [
      ["webhook-urgente:192.0.2.1", true, 429, "sin_cuota"],
      [undefined, false, 200, "provider_error"],
    ] as const) {
      const sentry = sentryEspia();
      const route = await cargarWebhook([], cuotaAgotada, sentry, sale);
      assert.equal((await route.POST(avisoDe("child_safety"))).status, estado);
      const [[, contexto] = []] = sentry.captureMessage.llamadas;
      assert.equal(sentry.captureMessage.llamadas.length, 1, causa);
      assert.equal(contexto?.level, "fatal");
      assert.equal((contexto?.tags as Record<string, unknown>).email_failure, causa);
      assert.match(JSON.stringify(contexto?.contexts), /00000000-0000-4000-8000-000000000001/);
    }
    // Los demas motivos tienen un resumen y la cola del panel: no son una emergencia.
    const sentry = sentryEspia();
    const route = await cargarWebhook([], "webhook:192.0.2.1", sentry);
    assert.equal((await route.POST(avisoDe("spam"))).status, 429);
    assert.equal(sentry.captureMessage.llamadas.length, 0);
  });
});
