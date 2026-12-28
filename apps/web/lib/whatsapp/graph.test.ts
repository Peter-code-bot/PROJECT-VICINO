import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { cargarReal } from "../pruebas/cargar-real";
import { CODIGO_HAY_QUE_RECONECTAR, CODIGO_LLAVE_EN_DUDA, MENSAJE_SIN_CONFIRMAR } from "./presentacion";

type Graph = typeof import("./graph");
type Cofre = typeof import("../redes/cofre");

const PHONE = "123456789012345";
const WA_ID = "5215512345678";
const WAMID = "wamid.HBgLNTIxNTUxMjM0NTY3OBUCABIYFjNFQjBDMUM3NkY4NkNBNjhBQjQ4RjMA";
const ENVIO = { phoneNumberId: PHONE, waId: WA_ID, texto: "Hola", idPropio: "22222222-2222-4222-8222-222222222222" };
/** Quien escribe sin ensenar su numero: Meta da este identificador. */
const BSUID = "MX.13491208655302741918";
const A_SU_IDENTIFICADOR = { phoneNumberId: PHONE, bsuid: BSUID, texto: "Hola", idPropio: ENVIO.idPropio };

interface Llamada {
  url: string;
  method: string | undefined;
  headers: Record<string, string>;
  body: unknown;
}

// graph.ts lleva "server-only": se carga con cargarReal, que lo sustituye.
const cargar = () => cargarReal<Graph>("lib/whatsapp/graph.ts");

function clienteFalso(respuesta: { status: number; json?: unknown; texto?: string } | Error) {
  const llamadas: Llamada[] = [];
  const fetchFalso: typeof fetch = async (entrada, init) => {
    const headers = new Headers(init?.headers);
    llamadas.push({
      url: String(entrada),
      method: init?.method,
      headers: Object.fromEntries(headers.entries()),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body,
    });
    if (respuesta instanceof Error) throw respuesta;
    const cuerpo = respuesta.texto ?? JSON.stringify(respuesta.json ?? {});
    return new Response(cuerpo, {
      status: respuesta.status,
      headers: { "content-type": respuesta.texto ? "text/html" : "application/json" },
    });
  };
  const cliente = { token: "TOKEN-SECRETO", version: "v27.0", baseUrl: "https://graph.test", fetch: fetchFalso };
  return { cliente, llamadas };
}

test("un texto se manda al endpoint de Meta con el Bearer, el + en el destino, sin vista previa y con nuestro identificador", async () => {
  const g = await cargar();
  const { cliente, llamadas } = clienteFalso({ status: 200, json: { messaging_product: "whatsapp", contacts: [{ input: `+${WA_ID}`, wa_id: WA_ID }], messages: [{ id: WAMID }] } });
  const r = await g.enviarTextoWhatsApp(cliente, { ...ENVIO, texto: "  Hola, sí hay pan.  " });
  assert.deepEqual(r, { ok: true, wamid: WAMID });
  assert.equal(llamadas.length, 1);
  const [l] = llamadas;
  assert.equal(l?.url, `https://graph.test/v27.0/${PHONE}/messages`);
  assert.equal(l?.method, "POST");
  assert.equal(l?.headers.authorization, "Bearer TOKEN-SECRETO");
  assert.equal(l?.headers["content-type"], "application/json");
  assert.deepEqual(l?.body, {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: `+${WA_ID}`,
    type: "text",
    text: { preview_url: false, body: "Hola, sí hay pan." },
    biz_opaque_callback_data: ENVIO.idPropio,
  });
});

test("a quien no enseña su número se le manda a su identificador, en recipient y sin to", async () => {
  const g = await cargar();
  const { cliente, llamadas } = clienteFalso({ status: 200, json: { messages: [{ id: WAMID }] } });
  assert.deepEqual(await g.enviarTextoWhatsApp(cliente, A_SU_IDENTIFICADOR), { ok: true, wamid: WAMID });
  assert.equal(llamadas[0]?.url, `https://graph.test/v27.0/${PHONE}/messages`);
  assert.deepEqual(llamadas[0]?.body, {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    recipient: BSUID,
    type: "text",
    text: { preview_url: false, body: "Hola" },
    biz_opaque_callback_data: ENVIO.idPropio,
  });
});

test("respondeA valido cita el mensaje; uno invalido se ignora", async () => {
  const g = await cargar();
  const ok = clienteFalso({ status: 200, json: { messages: [{ id: WAMID }] } });
  await g.enviarTextoWhatsApp(ok.cliente, { ...ENVIO, respondeA: WAMID });
  assert.deepEqual((ok.llamadas[0]?.body as { context?: unknown }).context, { message_id: WAMID });

  const malo = clienteFalso({ status: 200, json: { messages: [{ id: WAMID }] } });
  await g.enviarTextoWhatsApp(malo.cliente, { ...ENVIO, respondeA: "con espacios y raro" });
  assert.equal("context" in (malo.llamadas[0]?.body as object), false);
});

test("un error de Meta se traduce por codigo, conserva el detalle para Sentry y SI es un fallo confirmado", async () => {
  const g = await cargar();
  const { cliente } = clienteFalso({
    status: 400,
    json: {
      error: {
        message: "(#131047) Re-engagement message",
        type: "OAuthException",
        code: 131047,
        error_data: { messaging_product: "whatsapp", details: "Message failed to send because more than 24 hours have passed since the customer last replied to this number." },
        fbtrace_id: "AbCdEf",
      },
    },
  });
  const r = await g.enviarTextoWhatsApp(cliente, ENVIO);
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.equal(r.codigo, 131047);
  assert.equal(r.sinConfirmar, false);
  assert.match(r.mensajeUsuario, /24 horas/);
  assert.match(r.detalle, /^HTTP 400: \(#131047\) Re-engagement message \| Message failed .* \| fbtrace AbCdEf$/);
});

test("si Meta repite el token en su error, el detalle sale sin él", async () => {
  const g = await cargar();
  const token = `EAA${"b7Qx".repeat(50)}`;
  for (const [propio, eco] of [[token, token], [token, token.slice(0, 90)], ["pegado-por-error", "pegado-por-error"]] as const) {
    const { cliente } = clienteFalso({
      status: 400,
      json: { error: { message: `Malformed access token ${eco}`, type: "OAuthException", code: 190, fbtrace_id: "AbCdEf" } },
    });
    const lectura = await g.marcarLeidoWhatsApp({ ...cliente, token: propio }, { phoneNumberId: PHONE, wamid: WAMID });
    assert.deepEqual(lectura, { ok: false, codigo: 190, detalle: "HTTP 400: Malformed access token [token] | fbtrace AbCdEf" });
  }
});

test("si Meta cita el mensaje en su error, el detalle sale sin el wamid, que lleva codificado el teléfono", async () => {
  const g = await cargar();
  const { cliente } = clienteFalso({
    status: 400,
    json: {
      error: {
        message: "(#10) Application does not have permission for this action",
        code: 10,
        error_data: { details: `Message ${WAMID} cannot be marked as read.` },
      },
    },
  });
  const lectura = await g.marcarLeidoWhatsApp(cliente, { phoneNumberId: PHONE, wamid: WAMID });
  assert.deepEqual(lectura, {
    ok: false,
    codigo: 10,
    detalle: "HTTP 400: (#10) Application does not have permission for this action | Message [wamid] cannot be marked as read.",
  });
});

test("si Meta cita a la persona en su error, el detalle sale sin su identificador", async () => {
  const g = await cargar();
  for (const bsuid of [BSUID, "US.ENT.11815799212886844830"]) {
    const { cliente } = clienteFalso({
      status: 400,
      json: { error: { message: "(#131062) Recipient not supported", code: 131062, error_data: { details: `Recipient ${bsuid} cannot receive it.` } } },
    });
    assert.deepEqual(await g.enviarTextoWhatsApp(cliente, { ...A_SU_IDENTIFICADOR, bsuid }), {
      ok: false,
      codigo: 131062,
      detalle: "HTTP 400: (#131062) Recipient not supported | Recipient [persona] cannot receive it.",
      mensajeUsuario: g.mensajeParaUsuario(131062),
      sinConfirmar: false,
    });
  }
});

test("un 2xx sin identificador usable NO es un fallo reenviable: queda sin confirmar", async () => {
  const g = await cargar();
  for (const json of [{ messaging_product: "whatsapp" }, { messages: [{ id: "x".repeat(300) }] }, { messages: [{ id: "con espacios no" }] }]) {
    const { cliente } = clienteFalso({ status: 200, json });
    const r = await g.enviarTextoWhatsApp(cliente, ENVIO);
    assert.equal(r.ok, false);
    if (r.ok) return;
    assert.equal(r.sinConfirmar, true);
    assert.equal(r.codigo, null);
    // La misma frase que en un corte: con ella, el hilo quita la duda cuando llega el estado.
    assert.equal(r.mensajeUsuario, MENSAJE_SIN_CONFIRMAR);
  }
});

test("sin red y con tiempo agotado se distingue el motivo, no hay codigo y queda sin confirmar", async () => {
  const g = await cargar();
  const red = clienteFalso(new TypeError("fetch failed"));
  const r1 = await g.enviarTextoWhatsApp(red.cliente, ENVIO);
  assert.deepEqual(r1, { ok: false, codigo: null, detalle: "sin respuesta de la red", mensajeUsuario: MENSAJE_SIN_CONFIRMAR, sinConfirmar: true });

  const lento = clienteFalso(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
  const r2 = await g.enviarTextoWhatsApp(lento.cliente, ENVIO);
  assert.equal(r2.ok, false);
  if (r2.ok) return;
  assert.equal(r2.detalle, "tiempo de espera agotado");
  assert.equal(r2.sinConfirmar, true);
});

const errorDeMeta = (codigo: number) => ({ error: { message: `(#${codigo}) sintetico`, code: codigo } });

test("un 5xx en el que Meta fallo por dentro queda sin confirmar: el mensaje pudo haber salido", async () => {
  const g = await cargar();
  const enviar = async (respuesta: Parameters<typeof clienteFalso>[0]) =>
    g.enviarTextoWhatsApp(clienteFalso(respuesta).cliente, ENVIO);
  const dudoso = { ok: false, mensajeUsuario: MENSAJE_SIN_CONFIRMAR, sinConfirmar: true };

  // El HTML de un proxy, sin codigo.
  assert.deepEqual(await enviar({ status: 502, texto: "<html>Bad Gateway</html>" }), { ...dudoso, codigo: null, detalle: "HTTP 502: respuesta sin detalle" });
  for (const codigo of [1, 2, 131000, 131016]) {
    assert.deepEqual(await enviar({ status: 500, json: errorDeMeta(codigo) }), { ...dudoso, codigo, detalle: `HTTP 500: (#${codigo}) sintetico` });
  }
});

test("si el codigo dice que Meta lo rechazo, es un fallo aunque venga con un 5xx", async () => {
  const g = await cargar();
  for (const [status, codigo] of [[500, 3], [503, 190], [400, 1], [400, 131000], [400, 131016]] as const) {
    const r = await g.enviarTextoWhatsApp(clienteFalso({ status, json: errorDeMeta(codigo) }).cliente, ENVIO);
    assert.deepEqual(r, { ok: false, codigo, detalle: `HTTP ${status}: (#${codigo}) sintetico`, mensajeUsuario: g.mensajeParaUsuario(codigo), sinConfirmar: false });
  }
});

test("datos invalidos no llegan a la red", async () => {
  const g = await cargar();
  const { cliente, llamadas } = clienteFalso({ status: 200, json: { messages: [{ id: WAMID }] } });
  const a = await g.enviarTextoWhatsApp(cliente, { ...ENVIO, waId: "+52 55 1234" });
  const b = await g.enviarTextoWhatsApp(cliente, { ...ENVIO, phoneNumberId: "abc" });
  const c = await g.enviarTextoWhatsApp(cliente, { ...ENVIO, texto: "x".repeat(g.TEXTO_MAXIMO_WHATSAPP + 1) });
  const d = await g.enviarTextoWhatsApp(cliente, { ...ENVIO, texto: "   " });
  const e = await g.enviarTextoWhatsApp(cliente, { ...A_SU_IDENTIFICADOR, bsuid: "clara.mx" });
  for (const r of [a, b, c, d, e]) {
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.sinConfirmar, false);
  }
  assert.equal(llamadas.length, 0);
});

test("marcar como leido manda status read con el wamid, acepta el success de Meta y distingue la red", async () => {
  const g = await cargar();
  const { cliente, llamadas } = clienteFalso({ status: 200, json: { success: true } });
  const r = await g.marcarLeidoWhatsApp(cliente, { phoneNumberId: PHONE, wamid: WAMID });
  assert.deepEqual(r, { ok: true, codigo: null, detalle: null });
  assert.deepEqual(llamadas[0]?.body, { messaging_product: "whatsapp", status: "read", message_id: WAMID });

  const mal = clienteFalso({ status: 401, json: { error: { message: "Invalid OAuth access token", code: 190 } } });
  const r2 = await g.marcarLeidoWhatsApp(mal.cliente, { phoneNumberId: PHONE, wamid: WAMID });
  assert.equal(r2.ok, false);
  assert.equal(r2.codigo, 190);

  const sinRed = clienteFalso(new TypeError("fetch failed"));
  const r3 = await g.marcarLeidoWhatsApp(sinRed.cliente, { phoneNumberId: PHONE, wamid: WAMID });
  assert.deepEqual(r3, { ok: false, codigo: null, detalle: "sin respuesta de la red" });
});

/** De mentira y hecha al correr la prueba, con la forma de las de Meta. */
const LLAVE = `EAAfalsa${randomBytes(24).toString("hex")}`;
const APP_SECRET = randomBytes(16).toString("hex");
const EN_LA_BASE = { messages: [{ id: WAMID }] };
const error = (code: number, message = `(#${code}) sintetico`) => ({ error: { message, type: "OAuthException", code, fbtrace_id: "SINTETICO" } });
const RECHAZADA = { status: 401, json: error(190) };

/** Lo que se le pide a Meta con la llave de una tienda. Contesta lo que se le da, en orden; un Error es un corte. */
async function deUnaTienda(...respuestas: Array<{ status?: number; json?: unknown; texto?: string } | Error>) {
  const { Llave, pruebaDelAppSecret } = await cargarReal<Cofre>("lib/redes/cofre.ts");
  const llave = new Llave(LLAVE);
  const llamadas: Array<{ url: string; bearer: string | null; cuerpo: unknown }> = [];
  const visto = { rechazos: 0 };
  const cliente = {
    token: llave,
    version: "v27.0",
    baseUrl: "https://graph.test",
    fetch: (async (entrada, init) => {
      llamadas.push({ url: String(entrada), bearer: new Headers(init?.headers).get("authorization"), cuerpo: init?.body });
      const r = respuestas.shift();
      if (!r) throw new Error("llamada de mas a Meta");
      if (r instanceof Error) throw r;
      return new Response(r.texto ?? JSON.stringify(r.json ?? {}), { status: r.status ?? 200 });
    }) as typeof fetch,
    tienda: {
      prueba: (de: InstanceType<Cofre["Llave"]>) => pruebaDelAppSecret(de, APP_SECRET),
      rechazada: async () => (visto.rechazos++, CODIGO_HAY_QUE_RECONECTAR),
    },
  };
  return { cliente, llamadas, visto, prueba: pruebaDelAppSecret(llave, APP_SECRET) };
}

const corte = (nombre: "TimeoutError" | "TypeError") => Object.assign(new Error("x"), { name: nombre });

test("la llave de una tienda va en la cabecera y con su prueba; en la direccion no va nunca", async () => {
  const g = await cargar();
  const t = await deUnaTienda({ json: EN_LA_BASE });
  assert.deepEqual(await g.enviarTextoWhatsApp(t.cliente, ENVIO), { ok: true, wamid: WAMID });
  assert.equal(t.llamadas.length, 1);
  assert.equal(t.llamadas[0]?.url, `https://graph.test/v27.0/${PHONE}/messages?appsecret_proof=${t.prueba}`);
  assert.equal(t.llamadas[0]?.bearer, `Bearer ${LLAVE}`);
  assert.ok(!JSON.stringify([t.llamadas[0]?.url, t.llamadas[0]?.cuerpo]).includes(LLAVE));

  const conCampos = await deUnaTienda({});
  await g.pedirAGraph(conCampos.cliente, { metodo: "GET", ruta: "123456?fields=name" });
  assert.equal(conCampos.llamadas[0]?.url, `https://graph.test/v27.0/123456?fields=name&appsecret_proof=${t.prueba}`);
});

test("la llave de VICINO va sin prueba, y si Meta la rechaza no se pregunta otra vez", async () => {
  const g = await cargar();
  const { cliente, llamadas } = clienteFalso(RECHAZADA);
  const r = await g.enviarTextoWhatsApp(cliente, ENVIO);
  assert.deepEqual(llamadas.map((l) => l.url), [`https://graph.test/v27.0/${PHONE}/messages`]);
  assert.ok(!r.ok && r.codigo === 190 && !r.sinConfirmar);
});

test("un 190 suelto se pregunta otra vez, con la misma peticion, y el mensaje sale", async () => {
  const g = await cargar();
  const t = await deUnaTienda(RECHAZADA, { json: EN_LA_BASE });
  assert.deepEqual(await g.enviarTextoWhatsApp(t.cliente, ENVIO), { ok: true, wamid: WAMID });
  assert.equal(t.llamadas.length, 2);
  assert.deepEqual(t.llamadas[1], t.llamadas[0]);
  assert.equal(t.visto.rechazos, 0, "la llave sirve");
});

test("dos 190 seguidos: se avisa una vez a quien dio la llave y la persona lee que hacer", async () => {
  const g = await cargar();
  const t = await deUnaTienda(RECHAZADA, RECHAZADA);
  const r = await g.enviarTextoWhatsApp(t.cliente, ENVIO);
  assert.equal(t.llamadas.length, 2);
  assert.equal(t.visto.rechazos, 1);
  assert.ok(!r.ok);
  assert.deepEqual([r.codigo, r.sinConfirmar], [CODIGO_HAY_QUE_RECONECTAR, false]);
  assert.equal(r.mensajeUsuario, "Tu WhatsApp dejó de funcionar en VICINO. En Mis redes te decimos qué hacer.");
  assert.match(r.detalle, /HTTP 401: \(#190\) sintetico/);

  const lectura = await deUnaTienda(RECHAZADA, RECHAZADA);
  const visto = await g.marcarLeidoWhatsApp(lectura.cliente, { phoneNumberId: PHONE, wamid: WAMID });
  assert.deepEqual([visto.ok, visto.codigo, lectura.visto.rechazos], [false, CODIGO_HAY_QUE_RECONECTAR, 1]);
});

test("un 5xx o quedarse sin respuesta no dan la llave por perdida, y lo que quiza salio no se repite", async () => {
  const g = await cargar();
  const casos = [
    ["Meta fallo por dentro", [{ status: 500, json: error(2) }], 1, 2, true],
    ["un 502 sin explicar", [{ status: 502, texto: "<html>Bad Gateway</html>" }], 1, null, true],
    ["un 190 con un 503", [{ status: 503, json: error(190) }], 1, CODIGO_LLAVE_EN_DUDA, false],
    ["sin tiempo", [corte("TimeoutError")], 1, null, true],
    ["sin red", [corte("TypeError")], 1, null, true],
    ["un 2xx sin identificador", [{ json: {} }], 1, null, true],
    ["un 2xx con un 190 dentro", [{ json: error(190) }], 1, null, true],
    ["un 190 y luego sin tiempo", [RECHAZADA, corte("TimeoutError")], 2, null, true],
    ["un 190 y luego un 500", [RECHAZADA, { status: 500, json: error(1) }], 2, 1, true],
    ["un 190 y luego un 190 con un 503", [RECHAZADA, { status: 503, json: error(190) }], 2, CODIGO_LLAVE_EN_DUDA, false],
    ["un 190 y luego otro motivo", [RECHAZADA, { status: 400, json: error(131047) }], 2, 131047, false],
    ["otro motivo", [{ status: 403, json: error(10) }], 1, 10, false],
  ] as const;
  for (const [nombre, respuestas, llamadas, codigo, sinConfirmar] of casos) {
    const t = await deUnaTienda(...respuestas);
    const r = await g.enviarTextoWhatsApp(t.cliente, ENVIO);
    assert.ok(!r.ok, nombre);
    assert.deepEqual([t.llamadas.length, r.codigo, r.sinConfirmar, t.visto.rechazos], [llamadas, codigo, sinConfirmar, 0], nombre);
    if (sinConfirmar) assert.equal(r.mensajeUsuario, MENSAJE_SIN_CONFIRMAR, nombre);
  }
});

test("si Meta repite la llave de la tienda en su error, el detalle sale sin ella: ni entera ni cortada", async () => {
  const g = await cargar();
  const trozos = [LLAVE, LLAVE.slice(0, 25), LLAVE.slice(12, 40), LLAVE.slice(-14), `…${LLAVE.slice(20, 30)}…`];
  for (const trozo of trozos) {
    const malo = { status: 401, json: error(190, `Malformed access token ${trozo} for ${WA_ID}, code 7`) };
    const t = await deUnaTienda(malo, malo);
    const r = await g.enviarTextoWhatsApp(t.cliente, ENVIO);
    assert.ok(!r.ok);
    assert.match(r.detalle, /^HTTP 401: Malformed access token …?\[token\]…? for \[persona\], code 7 \| fbtrace SINTETICO$/);
    for (let i = 0; i + 10 <= LLAVE.length; i++) assert.ok(!r.detalle.includes(LLAVE.slice(i, i + 10)), trozo);
  }
});
