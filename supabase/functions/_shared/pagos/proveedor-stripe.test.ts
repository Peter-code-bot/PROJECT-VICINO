// Pruebas del adaptador de Stripe con un fetch falso: ninguna peticion sale a
// la red y la llave es un marcador (`rk_test_FALSO`), no una llave.
// Correr en local: deno test --cached-only --node-modules-dir=none --allow-env --allow-read supabase/functions/
import assert from "node:assert/strict";
import Stripe from "npm:stripe@23.3.0";

import { normalizarPagoStripe } from "./eventos.ts";
import { crearProveedorStripe } from "./proveedor-stripe.ts";
import { ErrorPagos } from "./tipos.ts";

interface Peticion {
  url: string;
  metodo: string;
  cabeceras: Headers;
  cuerpo: string;
}

const PI = {
  id: "pi_1Falso",
  object: "payment_intent",
  amount: 15000,
  amount_capturable: 0,
  amount_received: 15000,
  currency: "mxn",
  status: "succeeded",
  cancellation_reason: null,
  client_secret: "pi_1Falso_secret_FALSO",
  latest_charge: {
    id: "ch_1Falso",
    object: "charge",
    amount_refunded: 0,
    payment_method_details: { type: "card", card: { three_d_secure: { result: "authenticated" } } },
  },
};

function fetchFalso(responder: (p: Peticion) => Response | Promise<Response>) {
  const peticiones: Peticion[] = [];
  const f = (async (entrada: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(entrada, init);
    const p = { url: req.url, metodo: req.method, cabeceras: req.headers, cuerpo: await req.text() };
    peticiones.push(p);
    return await responder(p);
  }) as typeof fetch;
  return { f, peticiones };
}

const json = (cuerpo: unknown, status = 200) =>
  new Response(JSON.stringify(cuerpo), { status, headers: { "Content-Type": "application/json", "Request-Id": "req_falso" } });

Deno.test("capturar manda Idempotency-Key y Stripe-Account", async () => {
  const { f, peticiones } = fetchFalso(() => json(PI));
  const proveedor = crearProveedorStripe({ secreta: "rk_test_FALSO", webhook: null, fetch: f });
  const r = await proveedor.capturar({ pagoId: "pi_1Falso", cuentaId: "acct_1Falso", monto: 15000, clave: "op-1" });
  assert.equal(r.resultado, "ok");
  assert.equal(r.resultado === "ok" && r.pago.capturado, 15000);
  assert.equal(peticiones.length, 1);
  const p = peticiones[0]!;
  assert.equal(p.metodo, "POST");
  assert.match(p.url, /\/v1\/payment_intents\/pi_1Falso\/capture$/);
  assert.equal(p.cabeceras.get("Idempotency-Key"), "op-1");
  assert.equal(p.cabeceras.get("Stripe-Account"), "acct_1Falso");
  const cuerpo = new URLSearchParams(p.cuerpo);
  assert.equal(cuerpo.get("amount_to_capture"), "15000");
  assert.equal(cuerpo.get("expand[0]"), "latest_charge");
});

Deno.test("crearReserva: manual, mxn, solo tarjeta, 3DS any y sin comision si es 0", async () => {
  const { f, peticiones } = fetchFalso(() => json({ ...PI, status: "requires_payment_method", amount_received: 0 }));
  const proveedor = crearProveedorStripe({ secreta: "rk_test_FALSO", webhook: null, fetch: f });
  const r = await proveedor.crearReserva({ ordenId: "orden-1", cuentaId: "acct_1Falso", monto: 15000, comision: 0, clave: "op-2" });
  assert.deepEqual(r, { pagoId: "pi_1Falso", clientSecret: "pi_1Falso_secret_FALSO" });
  const p = peticiones[0]!;
  assert.match(p.url, /\/v1\/payment_intents$/);
  assert.equal(p.cabeceras.get("Idempotency-Key"), "op-2");
  assert.equal(p.cabeceras.get("Stripe-Account"), "acct_1Falso");
  const cuerpo = new URLSearchParams(p.cuerpo);
  assert.equal(cuerpo.get("amount"), "15000");
  assert.equal(cuerpo.get("currency"), "mxn");
  assert.equal(cuerpo.get("capture_method"), "manual");
  assert.equal(cuerpo.get("allowed_payment_method_types[0]"), "card");
  assert.equal(cuerpo.get("allowed_payment_method_types[1]"), null);
  assert.equal(cuerpo.has("payment_method_types[0]"), false);
  assert.equal(cuerpo.get("payment_method_options[card][request_three_d_secure]"), "any");
  assert.equal(cuerpo.get("metadata[orden_id]"), "orden-1");
  assert.equal(cuerpo.has("application_fee_amount"), false);

  // Con comision se manda; un rechazo de Stripe es cobro_suspendido.
  const otro = fetchFalso(() =>
    json({ error: { type: "invalid_request_error", code: "account_invalid", message: "x" } }, 400)
  );
  const p2 = crearProveedorStripe({ secreta: "rk_test_FALSO", webhook: null, fetch: otro.f });
  await assert.rejects(
    p2.crearReserva({ ordenId: "orden-1", cuentaId: "acct_1Falso", monto: 15000, comision: 300, clave: "op-3" }),
    (e: unknown) => e instanceof ErrorPagos && e.codigo === "cobro_suspendido",
  );
  assert.equal(new URLSearchParams(otro.peticiones[0]!.cuerpo).get("application_fee_amount"), "300");
});

Deno.test("verificarWebhook acepta una firma buena y rechaza un cuerpo cambiado", async () => {
  const secreto = "whsec_FALSO";
  const { f } = fetchFalso(() => json({}));
  const proveedor = crearProveedorStripe({ secreta: "rk_test_FALSO", webhook: secreto, fetch: f });
  const cuerpo = JSON.stringify({ id: "evt_1Falso", object: "event", type: "payment_intent.succeeded", account: "acct_1Falso",
    livemode: false, data: { object: { id: "pi_1Falso", object: "payment_intent" } } });
  const firmador = new Stripe("rk_test_FALSO", { httpClient: Stripe.createFetchHttpClient(f) });
  const firma = await firmador.webhooks.generateTestHeaderStringAsync({
    payload: cuerpo,
    secret: secreto,
    cryptoProvider: Stripe.createSubtleCryptoProvider(),
  });
  const evento = await proveedor.verificarWebhook(cuerpo, firma) as { id: string };
  assert.equal(evento.id, "evt_1Falso");
  const esFirmaInvalida = (e: unknown) => e instanceof ErrorPagos && e.codigo === "firma_invalida";
  await assert.rejects(proveedor.verificarWebhook(cuerpo.replace("pi_1Falso", "pi_2Falso"), firma), esFirmaInvalida);
  await assert.rejects(proveedor.verificarWebhook(cuerpo, null), esFirmaInvalida);
});

Deno.test("un error de red en capturar es desconocido", async () => {
  const { f, peticiones } = fetchFalso(() => {
    throw new TypeError("fetch failed");
  });
  const proveedor = crearProveedorStripe({ secreta: "rk_test_FALSO", webhook: null, fetch: f });
  const r = await proveedor.capturar({ pagoId: "pi_1Falso", cuentaId: "acct_1Falso", monto: 15000, clave: "op-4" });
  assert.deepEqual(r, { resultado: "desconocido", codigo: "proveedor_no_disponible" });
  // maxNetworkRetries: 1 -> dos intentos, los dos con la misma clave.
  assert.equal(peticiones.length, 2);
  for (const p of peticiones) assert.equal(p.cabeceras.get("Idempotency-Key"), "op-4");
});

Deno.test("normalizarPagoStripe solo acepta pagos en mxn", () => {
  assert.equal(normalizarPagoStripe(PI).capturado, 15000);
  const esIlegible = (e: unknown) =>
    e instanceof ErrorPagos && e.codigo === "proveedor_no_disponible";
  assert.throws(() => normalizarPagoStripe({ ...PI, currency: "usd" }), esIlegible);
  assert.throws(() => normalizarPagoStripe({ ...PI, currency: "MXN" }), esIlegible);
  assert.throws(() => normalizarPagoStripe({ ...PI, currency: undefined }), esIlegible);
});
