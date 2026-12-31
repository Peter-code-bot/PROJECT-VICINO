import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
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

/** Las cuotas gastadas: cual es, y de que se lleva la cuenta. */
const LA_DE_TODOS = "por hora webhook:192.0.2.1";
const LA_URGENTE = "por minuto webhook-urgente:listing:00000000-0000-4000-8000-000000000003";

async function cargarWebhook(emails: unknown[], agotada?: string, sentry = sentryEspia(), sale = true) {
  return cargarReal<RouteModule>("app/api/admin/report-webhook/route.ts", {
    stubs: {
      "@sentry/nextjs": sentry,
      "@/lib/rate-limit": {
        reportIpRateLimit: "por hora",
        reportUrgenteRateLimit: "por minuto",
        getClientIp: () => "192.0.2.1",
        check: async (limite: unknown, cuota: string) => ({ success: `${limite} ${cuota}` !== agotada }),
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

const SECRETO = "secreto-webhook-prueba";
const segundos = (hace = 0) => String(Math.floor(Date.now() / 1000) - hace);
const firmar = (hora: string, cuerpo: string, secreto = SECRETO) => `sha256=${createHmac("sha256", secreto).update(`${hora}.${cuerpo}`).digest("hex")}`;

/** El mismo aviso, con esas cabeceras en lugar del secreto. Una en null no va. */
async function conCabeceras(cabeceras: Record<string, string | null>, cuerpo?: string) {
  const puestas = Object.entries(cabeceras).filter((una): una is [string, string] => una[1] !== null);
  return new Request("https://vicinomarket.test/api/admin/report-webhook", {
    method: "POST", headers: Object.fromEntries(puestas), body: cuerpo ?? (await avisoDe("spam").text()),
  });
}

test("vale la firma del cuerpo con su hora, y tambien el secreto: la base de antes no firma", async () => {
  const cuerpo = await avisoDe("spam").text();
  const [ahora, hace4, hace6, adelantada] = [segundos(), segundos(4 * 60), segundos(6 * 60), segundos(-6 * 60)] as const;
  const conFirma = (hora: string | null, firma: string | null, secreto: string | null = null) =>
    ({ "x-webhook-timestamp": hora, "x-webhook-signature": firma, "x-webhook-secret": secreto });
  for (const [caso, cabeceras, status, avisos] of [
    ["solo la firma", conFirma(ahora, firmar(ahora, cuerpo)), 200, 0],
    ["la firma, a los cuatro minutos", conFirma(hace4, firmar(hace4, cuerpo)), 200, 0],
    ["las dos", conFirma(ahora, firmar(ahora, cuerpo), SECRETO), 200, 0],
    ["solo el secreto", conFirma(null, null, SECRETO), 200, 0],
    // Con el secreto no se pierde el aviso, y se sabe que la firma no cuadra antes de quitarlo.
    ["el secreto, y una firma que no es", conFirma(ahora, firmar(ahora, cuerpo, "otro"), SECRETO), 200, 1],
    ["el secreto, y una firma vieja", conFirma(hace6, firmar(hace6, cuerpo), SECRETO), 200, 1],
    ["ninguna", conFirma(null, null), 401, 0],
    ["una firma con otro secreto", conFirma(ahora, firmar(ahora, cuerpo, "otro")), 401, 0],
    ["la firma de otro cuerpo", conFirma(ahora, firmar(ahora, `${cuerpo} `)), 401, 0],
    ["con otra hora", conFirma(ahora, firmar(hace4, cuerpo)), 401, 0],
    ["a los seis minutos", conFirma(hace6, firmar(hace6, cuerpo)), 401, 0],
    ["seis minutos adelantada", conFirma(adelantada, firmar(adelantada, cuerpo)), 401, 0],
    ["sin su hora", conFirma(null, firmar(ahora, cuerpo)), 401, 0],
    ["con una hora que no es", conFirma("ahora", firmar("ahora", cuerpo)), 401, 0],
    ["sin su firma", conFirma(ahora, null), 401, 0],
    ["otro secreto", conFirma(null, null, "otro"), 401, 0],
  ] as const) {
    const [emails, sentry]: [unknown[], ReturnType<typeof sentryEspia>] = [[], sentryEspia()];
    await conEntorno({ SUPABASE_WEBHOOK_SECRET: SECRETO }, async () => {
      const route = await cargarWebhook(emails, undefined, sentry);
      const res = await route.POST(await conCabeceras(cabeceras, cuerpo));
      assert.deepEqual([res.status, emails.length, sentry.captureMessage.llamadas.length], [status, status === 200 ? 1 : 0, avisos], caso);
    });
    assert.ok(!JSON.stringify(sentry.captureMessage.llamadas).includes(SECRETO), caso);
  }
});

test("sin el secreto, un cuerpo enorme no se lee entero ni se firma", async () => {
  const cuerpo = JSON.stringify({ relleno: "x".repeat(70_000) });
  const ahora = segundos();
  await conEntorno({ SUPABASE_WEBHOOK_SECRET: SECRETO }, async () => {
    const route = await cargarWebhook([]);
    const res = await route.POST(await conCabeceras({ "x-webhook-timestamp": ahora, "x-webhook-signature": firmar(ahora, cuerpo) }, cuerpo));
    assert.equal(res.status, 401);
  });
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
      [LA_DE_TODOS, "child_safety", "spam"],
      [LA_URGENTE, "spam", "child_safety"],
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

test("muchos reportes urgentes sobre una cosa no dejan sin correo al de otra", async () => {
  await conEntorno({ SUPABASE_WEBHOOK_SECRET: SECRETO }, async () => {
    const emails: Correo[] = [];
    const route = await cargarWebhook(emails, LA_URGENTE);
    assert.equal((await route.POST(avisoDe("child_safety"))).status, 429);
    assert.equal((await route.POST(avisoDe("child_safety", "listing", { target_id: "00000000-0000-4000-8000-000000000009" }))).status, 200);
    assert.equal((await route.POST(avisoDe("child_safety", "user"))).status, 200);
    assert.deepEqual(emails.map((e) => e.urgent), [true, true]);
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
      [LA_URGENTE, true, 429, "sin_cuota"],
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
    const route = await cargarWebhook([], LA_DE_TODOS, sentry);
    assert.equal((await route.POST(avisoDe("spam"))).status, 429);
    assert.equal(sentry.captureMessage.llamadas.length, 0);
  });
});
