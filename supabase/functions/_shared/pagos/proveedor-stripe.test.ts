// Pruebas del adaptador de Stripe con un fetch falso: ninguna peticion sale a
// la red y la llave es un marcador (`rk_test_FALSO`), no una llave.
// Correr en local: deno test --cached-only --node-modules-dir=none --allow-env --allow-read supabase/functions/
import assert from "node:assert/strict";
import Stripe from "npm:stripe@23.3.0";

import { normalizarPagoStripe } from "./eventos.ts";
import { API_VERSION_STRIPE, crearProveedorStripe } from "./proveedor-stripe.ts";
import { CuentaSinAcceso, ErrorPagos } from "./tipos.ts";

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

// La cuenta del vendedor. Stripe contesta 400 a `POST /v1/accounts` en una plataforma
// nueva (comprobado en modo de prueba el 22-dic-2026): sin la v2 nadie se da de alta.
Deno.test("crearCuentaVendedor crea una cuenta v2: Express, tarifa al vendedor y perdidas a Stripe", async () => {
  const { f, peticiones } = fetchFalso(() => json({ id: "acct_1Falso", object: "v2.core.account", livemode: false }));
  const proveedor = crearProveedorStripe({ secreta: "rk_test_FALSO", webhook: null, fetch: f });
  const r = await proveedor.crearCuentaVendedor({ userId: "persona-1", clave: "cuenta-fila-0" });
  assert.deepEqual(r, { cuentaId: "acct_1Falso" });
  assert.equal(peticiones.length, 1);
  const p = peticiones[0]!;
  assert.equal(p.metodo, "POST");
  assert.equal(new URL(p.url).pathname, "/v2/core/accounts");
  assert.equal(p.cabeceras.get("Idempotency-Key"), "cuenta-fila-0");
  assert.equal(p.cabeceras.get("Stripe-Version"), API_VERSION_STRIPE);
  assert.equal(p.cabeceras.get("Stripe-Account"), null);
  // El cuerpo completo: nada de la persona viaja, Stripe se lo pide en su alta.
  assert.deepEqual(JSON.parse(p.cuerpo), {
    dashboard: "express",
    identity: { country: "MX" },
    defaults: { responsibilities: { fees_collector: "stripe", losses_collector: "stripe" } },
    configuration: { merchant: { capabilities: { card_payments: { requested: true } } } },
  });
});

Deno.test("enlaceAlta pide el enlace v2 de alta y vuelve a la app", async () => {
  const { f, peticiones } = fetchFalso(() =>
    json({ object: "v2.core.account_link", account: "acct_1Falso", url: "https://connect.stripe.com/setup/e/FALSO" })
  );
  const proveedor = crearProveedorStripe({ secreta: "rk_test_FALSO", webhook: null, fetch: f });
  const r = await proveedor.enlaceAlta({
    cuentaId: "acct_1Falso",
    volverA: "https://vicino.test/vender/pagos?volver=1",
    reintentarEn: "https://vicino.test/vender/pagos?reintentar=1",
  });
  assert.deepEqual(r, { url: "https://connect.stripe.com/setup/e/FALSO" });
  assert.equal(new URL(peticiones[0]!.url).pathname, "/v2/core/account_links");
  assert.equal(peticiones[0]!.cabeceras.get("Stripe-Account"), null);
  assert.deepEqual(JSON.parse(peticiones[0]!.cuerpo), {
    account: "acct_1Falso",
    use_case: {
      type: "account_onboarding",
      account_onboarding: {
        return_url: "https://vicino.test/vender/pagos?volver=1",
        refresh_url: "https://vicino.test/vender/pagos?reintentar=1",
      },
    },
  });
});

Deno.test("estadoCuenta lee la cuenta y dice si puede cobrar", async () => {
  const { f, peticiones } = fetchFalso(() => json({ id: "acct_1Falso", object: "account", charges_enabled: true }));
  const proveedor = crearProveedorStripe({ secreta: "rk_test_FALSO", webhook: null, fetch: f });
  assert.deepEqual(await proveedor.estadoCuenta("acct_1Falso"), { estado: "activa", puedeCobrar: true });
  assert.equal(new URL(peticiones[0]!.url).pathname, "/v1/accounts/acct_1Falso");
});

// La cuenta recien creada de la referencia de Stripe (docs.stripe.com/api/accounts/object): ya trae un motivo.
Deno.test("estadoCuenta: sin terminar el alta esta pendiente; terminada, el motivo de Stripe la restringe", async () => {
  const con = (details_submitted: boolean) =>
    crearProveedorStripe({
      secreta: "rk_test_FALSO",
      webhook: null,
      fetch: fetchFalso(() =>
        json({
          id: "acct_1Falso", object: "account", charges_enabled: false, details_submitted,
          requirements: { disabled_reason: "requirements.past_due", past_due: ["external_account", "tos_acceptance.date"] },
        })
      ).f,
    }).estadoCuenta("acct_1Falso");
  assert.deepEqual(await con(false), { estado: "pendiente", puedeCobrar: false });
  assert.deepEqual(await con(true), { estado: "restringida", puedeCobrar: false });
});

// Sin esto un alta rechazada solo decia "proveedor_no_disponible", sin una linea en el registro.
Deno.test("un rechazo de Stripe deja en el registro la operacion y la peticion, sin mensaje ni llave", async () => {
  const secretos = "The provided key 'rk_test_FALSO1234' does not have access to account 'acct_1Falso'";
  const casos: [number, unknown, Record<string, unknown>][] = [
    // v2 y v1 mandan el error con la misma forma; en v2 no siempre hay `type`.
    [403, { error: { code: "forbidden", message: secretos } }, { tipo: "StripePermissionError", estado: 403, codigo: "forbidden" }],
    [400, { error: { type: "invalid_request_error", message: secretos, param: "identity.country" } },
      { tipo: "StripeInvalidRequestError", estado: 400, codigo: null, parametro: "identity.country" }],
  ];
  for (const [status, cuerpo, esperado] of casos) {
    const lineas: string[] = [];
    const { f } = fetchFalso(() => json(cuerpo, status));
    const proveedor = crearProveedorStripe({
      secreta: "rk_test_FALSO", webhook: null, fetch: f, registrar: (linea) => { lineas.push(linea); },
    });
    await assert.rejects(
      proveedor.crearCuentaVendedor({ userId: "persona-1", clave: "cuenta-fila-0" }),
      (e: unknown) => e instanceof ErrorPagos && e.codigo === "proveedor_no_disponible" && e.http === 502,
    );
    assert.equal(lineas.length, 1);
    const linea = JSON.parse(lineas[0]!);
    assert.equal(linea.evento, "pagos.proveedor");
    assert.equal(linea.operacion, "crear_cuenta");
    assert.equal(linea.peticion, "req_falso");
    for (const [k, v] of Object.entries(esperado)) assert.equal(linea[k], v, `${status} ${k}`);
    for (const oculto of ["rk_test", "provided key", "acct_1Falso", "persona-1"]) {
      assert.equal(lineas[0]!.includes(oculto), false, `el registro no lleva ${oculto}`);
    }
  }
});

Deno.test("cada operacion fallida deja su nombre en el registro; una firma mala no", async () => {
  const lineas: string[] = [];
  const { f } = fetchFalso(() => json({ error: { type: "invalid_request_error", code: "resource_missing", message: "x" } }, 404));
  const p = crearProveedorStripe({
    secreta: "rk_test_FALSO", webhook: "whsec_FALSO", fetch: f, registrar: (linea) => { lineas.push(linea); },
  });
  const pago = { pagoId: "pi_1Falso", cuentaId: "acct_1Falso", clave: "op-9" };
  const calla = () => undefined;
  await p.enlaceAlta({ cuentaId: "acct_1Falso", volverA: "https://a.test", reintentarEn: "https://b.test" }).catch(calla);
  await p.estadoCuenta("acct_1Falso").catch(calla);
  await p.crearReserva({ ordenId: "o", cuentaId: "acct_1Falso", monto: 15000, comision: 0, clave: "op-9" }).catch(calla);
  await p.capturar({ ...pago, monto: 15000 });
  await p.anular(pago);
  await p.reembolsar({ ...pago, monto: 15000 });
  await p.consultarPago({ pagoId: "pi_1Falso", cuentaId: "acct_1Falso" }).catch(calla);
  await p.consultarContracargo({ contracargoId: "du_1Falso", cuentaId: "acct_1Falso" }).catch(calla);
  await p.listarContracargos({ pagoId: "pi_1Falso", cuentaId: "acct_1Falso" }).catch(calla);
  await p.verificarWebhook("{}", "t=1,v1=malo").catch(calla);
  assert.deepEqual(lineas.map((l) => JSON.parse(l).operacion), [
    "enlace_alta", "estado_cuenta", "crear_reserva", "capturar", "anular", "reembolsar", "consultar_pago", "consultar_contracargo",
    "listar_contracargos",
  ]);
});

Deno.test("una respuesta buena que no se puede usar tambien deja su linea", async () => {
  const lineas: string[] = [];
  const registrar = (linea: string) => { lineas.push(linea); };
  const con = (pi: unknown) =>
    crearProveedorStripe({ secreta: "rk_test_FALSO", webhook: null, fetch: fetchFalso(() => json(pi)).f, registrar });
  // La captura ocurrio, pero el pago viene en otra moneda: se consulta despues.
  const captura = await con({ ...PI, currency: "usd" })
    .capturar({ pagoId: "pi_1Falso", cuentaId: "acct_1Falso", monto: 15000, clave: "op-5" });
  assert.deepEqual(captura, { resultado: "desconocido", codigo: "proveedor_no_disponible" });
  // Un pago sin client_secret no se puede pagar en la pantalla.
  await assert.rejects(
    con({ ...PI, client_secret: null })
      .crearReserva({ ordenId: "orden-1", cuentaId: "acct_1Falso", monto: 15000, comision: 0, clave: "op-6" }),
    (e: unknown) => e instanceof ErrorPagos && e.codigo === "proveedor_no_disponible",
  );
  assert.deepEqual(lineas.map((l) => JSON.parse(l).operacion), ["capturar", "crear_reserva"]);
});

// Una disputa y su lista, como las da la referencia de Stripe (docs.stripe.com/api/disputes/list): lo mas nuevo primero.
const DISPUTA = {
  id: "du_1Falso", object: "dispute", amount: 15000, charge: "ch_1Falso", currency: "mxn", created: 1767225600,
  evidence_details: { due_by: 1768003199, has_evidence: false, past_due: false, submission_count: 0 },
  livemode: false, payment_intent: "pi_1Falso", reason: "fraudulent", status: "needs_response",
};
const listaDe = (...data: unknown[]) => ({ object: "list", url: "/v1/disputes", has_more: false, data });
const DE_ESE_PAGO = { pagoId: "pi_1Falso", cuentaId: "acct_1Falso" };

Deno.test("listarContracargos pide las disputas de ese pago en la cuenta del vendedor, de la mas vieja a la mas nueva", async () => {
  const perdida = { ...DISPUTA, id: "du_0Falso", amount: 4000, status: "lost", evidence_details: null };
  // Un campo que Stripe puede mandar expandido: el objeto en vez del id.
  const expandida = { ...DISPUTA, payment_intent: { id: "pi_1Falso", object: "payment_intent" } };
  const { f, peticiones } = fetchFalso(() => json(listaDe(expandida, perdida)));
  const proveedor = crearProveedorStripe({ secreta: "rk_test_FALSO", webhook: null, fetch: f });
  assert.deepEqual(await proveedor.listarContracargos(DE_ESE_PAGO), [
    { id: "du_0Falso", monto: 4000, motivo: "fraudulent", estado: "perdido", fechaLimite: null },
    { id: "du_1Falso", monto: 15000, motivo: "fraudulent", estado: "abierto", fechaLimite: "2026-01-09T23:59:59.000Z" },
  ]);
  assert.equal(peticiones.length, 1);
  const [p] = peticiones;
  assert.equal(p!.metodo, "GET");
  assert.equal(p!.cabeceras.get("Stripe-Account"), "acct_1Falso");
  const url = new URL(p!.url);
  assert.equal(url.pathname, "/v1/disputes");
  assert.deepEqual(Object.fromEntries(url.searchParams), { payment_intent: "pi_1Falso", limit: "100" });
});

Deno.test("listarContracargos: un pago sin disputas da una lista vacia, sin nada en el registro", async () => {
  const lineas: string[] = [];
  const proveedor = crearProveedorStripe({
    secreta: "rk_test_FALSO", webhook: null, fetch: fetchFalso(() => json(listaDe())).f, registrar: (linea) => { lineas.push(linea); },
  });
  assert.deepEqual(await proveedor.listarContracargos(DE_ESE_PAGO), []);
  assert.deepEqual(lineas, []);
});

// Una lista a medias no puede pasar por completa: la orden quedaria comparada sin haberlo sido.
Deno.test("listarContracargos: con error, cortada o que no se entiende, lanza y deja su linea", async () => {
  const cabeceras = { "Content-Type": "application/json", "Request-Id": "req_falso" };
  const cortada = JSON.stringify(listaDe(DISPUTA, { ...DISPUTA, id: "du_2Falso" })).slice(0, 420);
  const casos: Record<string, () => Response> = {
    "sin permiso": () => json({ error: { type: "invalid_request_error", code: "account_invalid", message: "x" } }, 403),
    "demasiadas peticiones": () => json({ error: { type: "invalid_request_error", code: "rate_limit", message: "x" } }, 429),
    "caido": () => json({ error: { type: "api_error", message: "x" } }, 500),
    "la red se corta": () => { throw new TypeError("fetch failed"); },
    "el cuerpo llega a la mitad": () => new Response(cortada, { status: 200, headers: cabeceras }),
    "el cuerpo se corta al leerlo": () =>
      new Response(new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode(cortada));
          c.error(new TypeError("connection closed"));
        },
      }), { status: 200, headers: cabeceras }),
    "faltan paginas": () => json({ ...listaDe(DISPUTA), has_more: true }),
    "sin decir si faltan": () => json({ object: "list", url: "/v1/disputes", data: [DISPUTA] }),
    "sin lista": () => json({ object: "list", url: "/v1/disputes", has_more: false }),
    "la disputa de otro pago": () => json(listaDe(DISPUTA, { ...DISPUTA, id: "du_2Falso", payment_intent: "pi_2Falso" })),
    "un estado que no se conoce": () => json(listaDe({ ...DISPUTA, status: "inventado" })),
    "sin monto": () => json(listaDe({ ...DISPUTA, amount: undefined })),
  };
  for (const [caso, responder] of Object.entries(casos)) {
    const lineas: string[] = [];
    const proveedor = crearProveedorStripe({
      secreta: "rk_test_FALSO", webhook: null, fetch: fetchFalso(responder).f, registrar: (linea) => { lineas.push(linea); },
    });
    await assert.rejects(
      proveedor.listarContracargos(DE_ESE_PAGO),
      (e: unknown) => e instanceof ErrorPagos && e.codigo === "proveedor_no_disponible" && e.http === 502,
      caso,
    );
    assert.deepEqual(lineas.map((l) => JSON.parse(l).operacion), ["listar_contracargos"], caso);
    assert.doesNotMatch(lineas[0]!, /rk_test|acct_1Falso|pi_1Falso/, caso);
  }
});

// Una tienda que cerro su cuenta contesta 403 `account_invalid`. Hacia fuera es el error de siempre.
Deno.test("al leer un pago o sus disputas, solo el 403 de la cuenta dice que no da acceso", async () => {
  const error = (type: string, estado: number, code?: string) => () => json({ error: { type, code, message: "x" } }, estado);
  const casos: Array<[caso: string, sinAcceso: boolean, responder: () => Response]> = [
    ["la cuenta ya no da acceso", true, error("invalid_request_error", 403, "account_invalid")],
    ["la llave no tiene ese permiso", false, error("invalid_request_error", 403, "more_permissions_required")],
    ["un 403 sin codigo", false, error("invalid_request_error", 403)],
    ["ese codigo en otra respuesta", false, error("invalid_request_error", 400, "account_invalid")],
    ["la llave vencio", false, error("invalid_request_error", 401, "api_key_expired")],
    ["demasiadas peticiones", false, error("invalid_request_error", 429, "rate_limit")],
    ["caido", false, error("api_error", 500)],
    ["la red se corta", false, () => { throw new TypeError("fetch failed"); }],
  ];
  for (const [caso, sinAcceso, responder] of casos) {
    const proveedor = crearProveedorStripe({ secreta: "rk_test_FALSO", webhook: null, fetch: fetchFalso(responder).f, registrar: () => undefined });
    for (const leer of [() => proveedor.consultarPago(DE_ESE_PAGO), () => proveedor.listarContracargos(DE_ESE_PAGO)]) {
      await assert.rejects(leer(), (e: unknown) => {
        assert.ok(e instanceof ErrorPagos, caso);
        assert.deepEqual([e.codigo, e.http, e.datos, e instanceof CuentaSinAcceso], ["proveedor_no_disponible", 502, undefined, sinAcceso], caso);
        return true;
      });
    }
  }
});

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
  const p2 = crearProveedorStripe({ secreta: "rk_test_FALSO", webhook: null, fetch: otro.f, registrar: () => undefined });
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

// docs.stripe.com/refunds: el banco puede rechazar una devolucion despues, y entonces queda `failed` en la lista del cargo.
Deno.test("consultarPago pide las devoluciones del cargo y no cuenta la que rechazo el banco", async () => {
  const devolucion = (status: string, amount: number) => ({ id: `re_${status}`, object: "refund", status, amount });
  const cargo = { ...PI.latest_charge, amount_refunded: 15000,
    refunds: { object: "list", has_more: false, data: [devolucion("failed", 11000), devolucion("succeeded", 4000)] } };
  const { f, peticiones } = fetchFalso(() => json({ ...PI, latest_charge: cargo }));
  const proveedor = crearProveedorStripe({ secreta: "rk_test_FALSO", webhook: null, fetch: f });
  assert.equal((await proveedor.consultarPago({ pagoId: "pi_1Falso", cuentaId: "acct_1Falso" })).reembolsado, 4000);
  const pedido = new URL(peticiones[0]!.url).searchParams;
  assert.deepEqual([pedido.get("expand[0]"), pedido.get("expand[1]")], ["latest_charge", "latest_charge.refunds"]);
});

Deno.test("reembolsar: una devolucion que nace rechazada es un rechazo, con su motivo", async () => {
  const pedir = (devolucion: Record<string, unknown>) => {
    const { f, peticiones } = fetchFalso((p) => json(p.metodo === "POST" ? { id: "re_1Falso", object: "refund", amount: 15000, ...devolucion } : PI));
    return crearProveedorStripe({ secreta: "rk_test_FALSO", webhook: null, fetch: f, registrar: () => undefined })
      .reembolsar({ pagoId: "pi_1Falso", cuentaId: "acct_1Falso", monto: 15000, clave: "op-7" }).then((r) => ({ r, peticiones }));
  };
  const casos: [Record<string, unknown>, string][] = [
    [{ status: "failed", failure_reason: "expired_or_canceled_card" }, "expired_or_canceled_card"],
    [{ status: "failed", failure_reason: "Con Espacios" }, "rechazo_proveedor"],
    [{ status: "canceled" }, "rechazo_proveedor"],
  ];
  for (const [devolucion, codigo] of casos) {
    const { r, peticiones } = await pedir(devolucion);
    assert.deepEqual(r, { resultado: "rechazo", codigo });
    assert.equal(peticiones.length, 1);
  }
  // En camino o hecha, se relee el pago.
  for (const status of ["pending", "succeeded"]) {
    const { r, peticiones } = await pedir({ status });
    assert.equal(r.resultado, "ok");
    assert.deepEqual(peticiones.map((p) => p.metodo), ["POST", "GET"]);
  }
});

Deno.test("un error de red en capturar es desconocido", async () => {
  const { f, peticiones } = fetchFalso(() => {
    throw new TypeError("fetch failed");
  });
  const proveedor = crearProveedorStripe({ secreta: "rk_test_FALSO", webhook: null, fetch: f, registrar: () => undefined });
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
