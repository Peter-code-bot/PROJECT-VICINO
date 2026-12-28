/**
 * Contrato del envio con el SDK de Resend.
 *
 * sendAdminEmail es el canal de alerta de los reportes de seguridad infantil y
 * su unica frontera real es el paquete `resend`. La prueba del webhook
 * (app/api/admin/report-webhook/route.test.ts) sustituye este envoltorio
 * entero, asi que un cambio del SDK en lo que manda por la red, o en la forma
 * del error que devuelve, no lo veia ninguna prueba.
 *
 * Aqui el paquete `resend` es el DE VERDAD y lo unico simulado es
 * globalThis.fetch: se comprueba lo que saldria por la red y lo que el
 * envoltorio hace con cada respuesta. No hay llave real ni sale nada a la red.
 */
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { cargarReal, sentryEspia } from "../pruebas/cargar-real";

type Envoltorio = typeof import("./resend");

// Inventada: ni el formato ni el valor son los de una llave de Resend.
const LLAVE = "llave-inventada-de-prueba";

const ENTORNO = {
  RESEND_API_KEY: LLAVE as string | undefined,
  ADMIN_EMAIL: "admin@vicinomarket.test",
  RESEND_FROM_NORMAL: "Prueba <moderacion@vicinomarket.test>",
  RESEND_FROM_URGENT: "Prueba urgente <alertas@vicinomarket.test>",
  // El SDK los lee al cargarse o al construirse: sin ellos va a api.resend.com.
  RESEND_BASE_URL: undefined,
  RESEND_USER_AGENT: undefined,
  RESEND_DEBUG: undefined,
};

const CORREO = { subject: "Reporte de prueba", html: "<p>Hola</p>" };

/** Fija variables de entorno durante `fn` y deja las de antes al terminar. */
async function conEntorno(valores: Record<string, string | undefined>, fn: () => Promise<void>) {
  const antes = Object.fromEntries(Object.keys(valores).map((k) => [k, process.env[k]]));
  const poner = (v: Record<string, string | undefined>) => {
    for (const [k, valor] of Object.entries(v)) {
      if (valor === undefined) delete process.env[k];
      else process.env[k] = valor;
    }
  };
  poner(valores);
  try {
    await fn();
  } finally {
    poner(antes);
  }
}

interface Peticion {
  url: string;
  metodo: string;
  autorizacion: string | null;
  tipo: string | null;
  cuerpo: Record<string, unknown>;
}

const fetchDeVerdad = globalThis.fetch;

/**
 * Sustituye globalThis.fetch mientras dura la prueba (node:test lo devuelve a
 * su sitio al acabar) y guarda cada peticion. Se lee a traves de Request para
 * que de igual si el SDK llama fetch(url, init) o fetch(Request).
 */
function simularFetch(t: TestContext, responder: () => Response | Promise<Response>): Peticion[] {
  const peticiones: Peticion[] = [];
  t.mock.method(globalThis, "fetch", async (entrada: RequestInfo | URL, init?: RequestInit) => {
    const peticion = new Request(entrada, init);
    peticiones.push({
      url: peticion.url,
      metodo: peticion.method,
      autorizacion: peticion.headers.get("authorization"),
      tipo: peticion.headers.get("content-type"),
      cuerpo: JSON.parse(await peticion.text()) as Record<string, unknown>,
    });
    return responder();
  });
  return peticiones;
}

const json = (estado: number, cuerpo: unknown) =>
  new Response(JSON.stringify(cuerpo), { status: estado, headers: { "content-type": "application/json" } });

/** El envoltorio lee su configuracion al cargarse: se carga con el entorno ya puesto. */
async function cargarEnvoltorio(sentry = sentryEspia()) {
  return cargarReal<Envoltorio>("lib/email/resend.ts", { stubs: { "@sentry/nextjs": sentry } });
}

test("con llave: POST a api.resend.com/emails con la llave y el correo en JSON", async (t) => {
  const peticiones = simularFetch(t, () => json(200, { id: "00000000-0000-4000-8000-000000000001" }));
  const sentry = sentryEspia();
  await conEntorno(ENTORNO, async () => {
    const { sendAdminEmail } = await cargarEnvoltorio(sentry);

    assert.deepEqual(await sendAdminEmail(CORREO), { sent: true });
    assert.deepEqual(await sendAdminEmail({ ...CORREO, urgent: true }), { sent: true });
  });

  assert.equal(peticiones.length, 2);
  for (const [i, remitente] of [ENTORNO.RESEND_FROM_NORMAL, ENTORNO.RESEND_FROM_URGENT].entries()) {
    const peticion = peticiones[i];
    assert.ok(peticion);
    assert.equal(peticion.url, "https://api.resend.com/emails");
    assert.equal(peticion.metodo, "POST");
    assert.equal(peticion.autorizacion, `Bearer ${LLAVE}`);
    assert.match(String(peticion.tipo), /^application\/json\b/);
    assert.equal(peticion.cuerpo.from, remitente);
    // La API acepta un destinatario suelto o una lista: las dos formas valen.
    assert.deepEqual([peticion.cuerpo.to].flat(), [ENTORNO.ADMIN_EMAIL]);
    assert.equal(peticion.cuerpo.subject, CORREO.subject);
    assert.equal(peticion.cuerpo.html, CORREO.html);
  }
  assert.equal(sentry.captureMessage.llamadas.length, 0);
  assert.equal(sentry.captureException.llamadas.length, 0);
});

test("la API rechaza el envio (422): error de proveedor con el nombre y el mensaje de Resend", async (t) => {
  t.mock.method(console, "error", () => {});
  const rechazo = {
    statusCode: 422,
    name: "validation_error",
    message: "The vicinomarket.test domain is not verified.",
  };
  const peticiones = simularFetch(t, () => json(422, rechazo));
  const sentry = sentryEspia();
  await conEntorno(ENTORNO, async () => {
    const { sendAdminEmail } = await cargarEnvoltorio(sentry);

    assert.deepEqual(await sendAdminEmail({ ...CORREO, urgent: true }), {
      sent: false,
      reason: "provider_error",
      detail: `${rechazo.name}: ${rechazo.message}`,
    });
  });

  assert.equal(peticiones.length, 1);
  // El nombre del rechazo es lo que separa en Sentry un fallo de configuracion
  // de uno pasajero: tiene que llegar tal cual lo manda Resend.
  assert.equal(sentry.captureException.llamadas.length, 0);
  assert.equal(sentry.captureMessage.llamadas.length, 1);
  const aviso = sentry.captureMessage.llamadas[0]?.[1] as { level?: string; tags?: Record<string, string> };
  assert.equal(aviso.level, "error");
  assert.equal(aviso.tags?.failure, "provider_error");
  assert.equal(aviso.tags?.resend_error, rechazo.name);
  assert.equal(aviso.tags?.resend_status, "422");
});

test("si Resend no contesta, a los 8 segundos se deja de esperar y se dice", { timeout: 20_000 }, async (t) => {
  t.mock.method(console, "error", () => {});
  const topes: number[] = [];
  const tope = new AbortController();
  t.mock.method(AbortSignal, "timeout", (ms: number) => { topes.push(ms); return tope.signal; });
  // Como el de verdad: colgado hasta que alguien lo suelta.
  t.mock.method(globalThis, "fetch", (_: unknown, init?: RequestInit) =>
    new Promise((_listo, falla) => { init?.signal?.addEventListener("abort", () => falla(init.signal?.reason)); }));
  const sentry = sentryEspia();
  await conEntorno(ENTORNO, async () => {
    const { sendAdminEmail } = await cargarEnvoltorio(sentry);
    const envio = sendAdminEmail({ ...CORREO, urgent: true });
    setTimeout(() => tope.abort(new DOMException("tarda", "TimeoutError")), 10);
    const resultado = await envio;
    assert.ok(!resultado.sent);
    assert.equal(resultado.reason, "provider_error");
  });
  assert.deepEqual(topes, [8_000]);
  const aviso = sentry.captureMessage.llamadas[0]?.[1] as { level?: string; tags?: Record<string, string> };
  assert.equal(aviso.level, "error");
  assert.equal(aviso.tags?.resend_status, "sin_respuesta_a_tiempo");
});

test("un error que no es JSON (502 de una pasarela): error de proveedor, sin lanzar", async (t) => {
  t.mock.method(console, "error", () => {});
  const peticiones = simularFetch(
    t,
    () => new Response("<html><body>Bad Gateway</body></html>", { status: 502, headers: { "content-type": "text/html" } }),
  );
  await conEntorno(ENTORNO, async () => {
    const { sendAdminEmail } = await cargarEnvoltorio();

    const resultado = await sendAdminEmail(CORREO);
    assert.equal(resultado.sent, false);
    assert.ok(!resultado.sent);
    assert.equal(resultado.reason, "provider_error");
    assert.match(resultado.detail, /^application_error: \S/);
  });
  assert.equal(peticiones.length, 1);
});

test("la red se corta (fetch rechaza): error de proveedor, sin lanzar", async (t) => {
  t.mock.method(console, "error", () => {});
  const peticiones = simularFetch(t, () => {
    throw new TypeError("fetch failed");
  });
  const sentry = sentryEspia();
  await conEntorno(ENTORNO, async () => {
    const { sendAdminEmail } = await cargarEnvoltorio(sentry);

    const resultado = await sendAdminEmail(CORREO);
    assert.ok(!resultado.sent);
    assert.equal(resultado.reason, "provider_error");
    assert.match(resultado.detail, /^application_error: \S/);
  });

  assert.equal(peticiones.length, 1);
  assert.equal(sentry.captureException.llamadas.length, 0);
  assert.equal(sentry.captureMessage.llamadas.length, 1);
  const aviso = sentry.captureMessage.llamadas[0]?.[1] as { level?: string; tags?: Record<string, string> };
  assert.equal(aviso.level, "warning");
  assert.equal(aviso.tags?.resend_error, "application_error");
  assert.equal(aviso.tags?.resend_status, "sin_respuesta");
});

test("lo que se reporta no lleva direcciones de correo", async (t) => {
  const escrito: unknown[] = [];
  t.mock.method(console, "error", (...partes: unknown[]) => { escrito.push(...partes); });
  simularFetch(t, () => json(403, { statusCode: 403, name: "validation_error", message: `You can only send to ${ENTORNO.ADMIN_EMAIL}.` }));
  const sentry = sentryEspia();
  await conEntorno(ENTORNO, async () => {
    const { sendAdminEmail } = await cargarEnvoltorio(sentry);
    const resultado = await sendAdminEmail(CORREO);
    assert.ok(!resultado.sent);
    assert.equal(resultado.detail, "validation_error: You can only send to [correo].");
  });
  assert.doesNotMatch(JSON.stringify([sentry.captureMessage.llamadas, escrito]), /@/);
});

test("sin llave: «no configurado» y no se llama a fetch", async (t) => {
  t.mock.method(console, "warn", () => {});
  const peticiones = simularFetch(t, () => json(200, { id: "no-deberia-pedirse" }));
  const sentry = sentryEspia();
  await conEntorno({ ...ENTORNO, RESEND_API_KEY: undefined }, async () => {
    const { sendAdminEmail } = await cargarEnvoltorio(sentry);

    const resultado = await sendAdminEmail({ ...CORREO, urgent: true });
    assert.ok(!resultado.sent);
    assert.equal(resultado.reason, "not_configured");
    assert.match(resultado.detail, /RESEND_API_KEY/);
  });

  assert.equal(peticiones.length, 0);
  assert.equal(sentry.captureMessage.llamadas.length, 1);
  const aviso = sentry.captureMessage.llamadas[0]?.[1] as { level?: string; tags?: Record<string, string> };
  assert.equal(aviso.level, "error");
  assert.equal(aviso.tags?.failure, "not_configured");
});

test("al terminar, globalThis.fetch vuelve a ser el de Node", () => {
  assert.equal(globalThis.fetch, fetchDeVerdad);
});
