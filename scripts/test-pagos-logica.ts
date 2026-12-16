/** Logica pura del carril Edge de Pago al recibir (supabase/functions/_shared/pagos).
 * Corre con `pnpm exec tsx scripts/test-pagos-logica.ts`, sin Deno, sin red y sin
 * llaves: los modulos que prueba no usan Deno ni npm:. Imprime PASS por prueba y
 * sale con 1 si algo falla. */
import assert from "node:assert/strict";

import { ESTADOS_ORDEN, ESTADOS_VIVOS, TRANSICIONES, transicionValida } from "../supabase/functions/_shared/pagos/transiciones.ts";
import { esCentavos, parametrosDeMonto } from "../supabase/functions/_shared/pagos/montos.ts";
import { leerConfig } from "../supabase/functions/_shared/pagos/config.ts";
import { respuestaDeError, traducirErrorRpc } from "../supabase/functions/_shared/pagos/errores.ts";
import {
  cabecerasCors,
  igualEnTiempoConstante,
  leerCuerpo,
  responder,
} from "../supabase/functions/_shared/pagos/http.ts";
import { HINTS_PAGOS, HTTP_DE_HINT, HTTP_DE_SQLSTATE, soloIdsInternos } from "../supabase/functions/_shared/pagos/contrato.ts";
import { clienteRpcDe } from "../supabase/functions/_shared/pagos/rpc.ts";
import { ErrorPagos, type EstadoOrden } from "../supabase/functions/_shared/pagos/tipos.ts";
import {
  normalizarContracargoStripe,
  normalizarCuentaStripe,
  normalizarPagoStripe,
  resumirEventoStripe,
} from "../supabase/functions/_shared/pagos/eventos.ts";
import { clasificarErrorStripe } from "../supabase/functions/_shared/pagos/stripe-errores.ts";

let pruebas = 0;
async function test(nombre: string, fn: () => void | Promise<void>) {
  await fn();
  pruebas++;
  console.log(`PASS ${nombre}`);
}

const conCodigo = (codigo: string) => (e: unknown) => e instanceof ErrorPagos && e.codigo === codigo;
const conMensaje = (mensaje: string) => (e: unknown) => e instanceof Error && e.message === mensaje;

function lector(vars: Record<string, string>) {
  return (n: string) => vars[n];
}

const BASE_PRUEBA = {
  PAGOS_MODO: "prueba",
  PAGOS_PROVEEDOR: "stripe",
  PAGOS_SITIO_URL: "https://vicino.test",
  STRIPE_SECRET_KEY: "rk_test_FALSO",
  STRIPE_PUBLISHABLE_KEY: "pk_test_FALSO",
  STRIPE_WEBHOOK_SECRET: "whsec_FALSO",
};

async function main() {
  // ---------------------------------------------------------------- T-10
  await test("transiciones: 17 validas", () => {
    const esperadas: Array<[EstadoOrden, EstadoOrden]> = [
      ["pendiente_pago", "autorizada"], ["pendiente_pago", "expirada"], ["pendiente_pago", "cancelada"],
      ["autorizada", "captura_pendiente"], ["autorizada", "cancelada"], ["autorizada", "en_disputa"],
      ["captura_pendiente", "cobrada"], ["captura_pendiente", "captura_fallida"],
      ["captura_fallida", "captura_pendiente"], ["captura_fallida", "cancelada"], ["captura_fallida", "en_disputa"],
      ["cobrada", "en_disputa"], ["cobrada", "reembolsada"],
      ["en_disputa", "cobrada"], ["en_disputa", "captura_pendiente"], ["en_disputa", "cancelada"],
      ["en_disputa", "reembolsada"],
    ];
    assert.equal(ESTADOS_ORDEN.length, 9);
    let validas = 0;
    for (const de of ESTADOS_ORDEN) {
      for (const a of ESTADOS_ORDEN) {
        const esperada = esperadas.some(([x, y]) => x === de && y === a);
        assert.equal(transicionValida(de, a), esperada, `${de} -> ${a}`);
        if (esperada) validas++;
      }
    }
    assert.equal(validas, 17);
    for (const terminal of ["cancelada", "expirada", "reembolsada"] as const) {
      assert.equal(TRANSICIONES[terminal].length, 0);
    }
    assert.deepEqual([...ESTADOS_VIVOS].sort(),
      ["autorizada", "captura_fallida", "captura_pendiente", "en_disputa", "pendiente_pago"]);
  });

  await test("montos", () => {
    assert.equal(esCentavos(15000), true);
    assert.equal(esCentavos(150.5), false);
    assert.equal(esCentavos(-1), false);
    assert.equal(esCentavos("15000"), false);
    assert.equal(esCentavos(Number.NaN), false);
    assert.deepEqual(parametrosDeMonto({ monto: 15000, comision: 0 }), { amount: 15000 });
    assert.deepEqual(parametrosDeMonto({ monto: 15000, comision: 300 }), { amount: 15000, application_fee_amount: 300 });
    assert.throws(() => parametrosDeMonto({ monto: 0, comision: 0 }), (e: any) => e.codigo === "monto_invalido");
    assert.throws(() => parametrosDeMonto({ monto: 150001, comision: 0 }), conCodigo("monto_invalido"));
    assert.throws(() => parametrosDeMonto({ monto: 999, comision: 0 }), conCodigo("monto_invalido"));
    assert.throws(() => parametrosDeMonto({ monto: 15000, comision: 15000 }), conCodigo("monto_invalido"));
    assert.throws(() => parametrosDeMonto({ monto: 15000, comision: -1 }), conCodigo("monto_invalido"));
  });

  await test("config", () => {
    const sinModo: Record<string, string> = { ...BASE_PRUEBA };
    delete sinModo.PAGOS_MODO;
    assert.throws(() => leerConfig(lector(sinModo)), conMensaje("config_incompleta:PAGOS_MODO"));
    assert.throws(() => leerConfig(lector({ ...BASE_PRUEBA, PAGOS_MODO: "otro" })), conMensaje("config_invalida:PAGOS_MODO"));
    // El proveedor falso nunca corre en produccion.
    assert.throws(
      () => leerConfig(lector({ PAGOS_MODO: "produccion", PAGOS_PROVEEDOR: "falso", PAGOS_SITIO_URL: "https://vicino.test" })),
      conMensaje("config_invalida:PAGOS_PROVEEDOR"),
    );
    assert.throws(() => leerConfig(lector({ ...BASE_PRUEBA, STRIPE_SECRET_KEY: "rk_live_FALSO" })),
      conMensaje("config_invalida:STRIPE_SECRET_KEY"));
    assert.throws(() => leerConfig(lector({ ...BASE_PRUEBA, STRIPE_SECRET_KEY: "sk_test_FALSO" })),
      conMensaje("config_invalida:STRIPE_SECRET_KEY"));
    assert.throws(() => leerConfig(lector({ ...BASE_PRUEBA, STRIPE_PUBLISHABLE_KEY: "pk_live_FALSO" })),
      conMensaje("config_invalida:STRIPE_PUBLISHABLE_KEY"));
    assert.throws(() => leerConfig(lector({ ...BASE_PRUEBA, STRIPE_WEBHOOK_SECRET: "otra" })),
      conMensaje("config_invalida:STRIPE_WEBHOOK_SECRET"));
    const sinWebhook: Record<string, string> = { ...BASE_PRUEBA };
    delete sinWebhook.STRIPE_WEBHOOK_SECRET;
    assert.throws(() => leerConfig(lector(sinWebhook)), conMensaje("config_incompleta:STRIPE_WEBHOOK_SECRET"));
    assert.throws(() => leerConfig(lector({ ...BASE_PRUEBA, PAGOS_SITIO_URL: "http://vicino.test" })),
      conMensaje("config_invalida:PAGOS_SITIO_URL"));
    assert.throws(() => leerConfig(lector({ ...BASE_PRUEBA, PAGOS_MODO: "produccion",
      STRIPE_SECRET_KEY: "rk_live_FALSO", STRIPE_PUBLISHABLE_KEY: "pk_live_FALSO", PAGOS_SITIO_URL: "http://localhost:3000" })),
      conMensaje("config_invalida:PAGOS_SITIO_URL"));
    assert.throws(() => leerConfig(lector({ ...BASE_PRUEBA, PAGOS_TRABAJADOR_SECRET: "corto" })),
      conMensaje("config_invalida:PAGOS_TRABAJADOR_SECRET"));

    const local = leerConfig(lector({ ...BASE_PRUEBA, PAGOS_SITIO_URL: "http://localhost:3000/" }));
    assert.equal(local.sitioUrl, "http://localhost:3000");
    const c = leerConfig(lector(BASE_PRUEBA));
    assert.equal(c.habilitado, false);
    assert.equal(c.modo, "prueba");
    assert.equal(c.proveedor, "stripe");
    assert.equal(c.sitioUrl, "https://vicino.test");
    assert.equal(c.trabajadorSecreto, null);
    assert.equal(c.sentryDsn, null);
    assert.equal(leerConfig(lector({ ...BASE_PRUEBA, PAGOS_HABILITADO: "1" })).habilitado, false);
    assert.equal(leerConfig(lector({ ...BASE_PRUEBA, PAGOS_HABILITADO: "true" })).habilitado, true);
    const falso = leerConfig(lector({ PAGOS_MODO: "prueba", PAGOS_PROVEEDOR: "falso", PAGOS_SITIO_URL: "https://vicino.test" }));
    assert.equal(falso.proveedor, "falso");
    assert.equal(falso.stripeSecreta, null);
    const prod = leerConfig(lector({ ...BASE_PRUEBA, PAGOS_MODO: "produccion",
      STRIPE_SECRET_KEY: "rk_live_FALSO", STRIPE_PUBLISHABLE_KEY: "pk_live_FALSO" }));
    assert.equal(prod.modo, "produccion");
  });

  await test("errores", async () => {
    assert.deepEqual([traducirErrorRpc({ code: "PT409", hint: "tope_semanal_vendedor" })].map(e => [e.codigo, e.http]),
      [["tope_semanal_vendedor", 409]]);
    assert.equal(traducirErrorRpc({ code: "PT409", hint: "inventado" }).codigo, "error_interno");
    assert.equal(traducirErrorRpc({ code: "42501", hint: null }).codigo, "no_autorizado");
    assert.equal(traducirErrorRpc({ code: "23505" }).http, 500);
    // Un hint conocido con el SQLSTATE de otro grupo no se cree.
    assert.equal(traducirErrorRpc({ code: "PT404", hint: "tope_semanal_vendedor" }).codigo, "error_interno");
    assert.equal(traducirErrorRpc({ code: "PT422", hint: "monto_fuera_de_rango" }).http, 422);

    // respuestaDeError: el HTTP del hint; los internos y lo desconocido salen como error_interno.
    const r409 = respuestaDeError(new ErrorPagos("codigo_incorrecto", 409, { intentosRestantes: 3 }));
    assert.equal(r409.status, 409);
    assert.deepEqual(await r409.json(), { ok: false, error: "codigo_incorrecto", datos: { intentosRestantes: 3 } });
    const interno = respuestaDeError(new ErrorPagos("canal_de_servidor", 403));
    assert.equal(interno.status, 500);
    assert.deepEqual(await interno.json(), { ok: false, error: "error_interno" });
    const otro = respuestaDeError(new Error("detalle de postgres con datos"));
    assert.equal(otro.status, 500);
    assert.equal((await otro.text()).includes("postgres"), false);

    // clienteRpcDe traduce los errores y no deja pasar el texto de una excepcion.
    const rpc = clienteRpcDe(async (f) => {
      if (f === "bien") return { data: { x: 1 }, error: null };
      if (f === "mal") return { data: null, error: { code: "PT404", hint: "orden_no_disponible" } };
      throw new Error("ECONNRESET con datos");
    });
    assert.deepEqual(await rpc.llamar("bien"), { x: 1 });
    await assert.rejects(rpc.llamar("mal"), conCodigo("orden_no_disponible"));
    await assert.rejects(rpc.llamar("red"), conCodigo("error_interno"));

    // Contrato: hints sin repetir y con un HTTP de la lista.
    assert.equal(new Set(HINTS_PAGOS).size, HINTS_PAGOS.length);
    const httpValidos = new Set([...Object.values(HTTP_DE_SQLSTATE), 400, 401, 500, 502, 503]);
    for (const h of HINTS_PAGOS) assert.ok(httpValidos.has(HTTP_DE_HINT[h] as number), h);
  });

  await test("http", async () => {
    assert.equal(igualEnTiempoConstante("abc", "abc"), true);
    assert.equal(igualEnTiempoConstante("abc", "abd"), false);
    assert.equal(igualEnTiempoConstante("abc", "abcd"), false);

    const r = responder(503, { ok: false, error: "pagos_apagados" });
    assert.equal(r.status, 503);
    for (const [k, v] of Object.entries(cabecerasCors)) assert.equal(r.headers.get(k), v);
    assert.match(r.headers.get("content-type") ?? "", /^application\/json/);
    assert.deepEqual(await r.json(), { ok: false, error: "pagos_apagados" });

    const pedir = (cuerpo: string) => new Request("https://f.test/x", { method: "POST", body: cuerpo });
    assert.deepEqual(await leerCuerpo(pedir('{"accion":"estado"}')), { accion: "estado" });
    await assert.rejects(leerCuerpo(pedir(JSON.stringify({ x: "a".repeat(5 * 1024) }))), conCodigo("solicitud_invalida"));
    await assert.rejects(leerCuerpo(pedir("[1,2]")), conCodigo("solicitud_invalida"));
    await assert.rejects(leerCuerpo(pedir("null")), conCodigo("solicitud_invalida"));
    await assert.rejects(leerCuerpo(pedir("{no json")), conCodigo("solicitud_invalida"));
    await assert.rejects(leerCuerpo(pedir("")), conCodigo("solicitud_invalida"));

    // A Sentry solo van ids internos con llave conocida.
    assert.deepEqual(
      soloIdsInternos({
        orden_id: "11111111-1111-4111-8111-111111111111",
        pago: "pi_123",
        operacion_id: "no-es-uuid",
        correo: "a@b.test",
      }),
      { orden_id: "11111111-1111-4111-8111-111111111111" },
    );
  });


  // ---------------------------------------------------------------- T-11
  // Fixtures con la forma de la API de Stripe (tipos de stripe@23.3.0); los ids son inventados.
  const evento = (type: string, object: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
    id: "evt_1Falso", object: "event", type, account: "acct_1Falso", livemode: false,
    api_version: "2026-11-18.endive", created: 1765900000, data: { object }, ...extra,
  });
  const pi = { id: "pi_1Falso", object: "payment_intent", amount: 15000, status: "requires_capture",
    receipt_email: "comprador@correo.test" };
  const cargo = { id: "ch_1Falso", object: "charge", payment_intent: "pi_1Falso", amount_refunded: 5000,
    billing_details: { email: "comprador@correo.test", name: "Nombre" } };
  const disputa = { id: "dp_1Falso", object: "dispute", payment_intent: "pi_1Falso", charge: "ch_1Falso",
    amount: 15000, status: "needs_response", reason: "product_not_received" };

  await test("eventos de Stripe: un resumen minimo por tipo", () => {
    const casos: Array<[string, Record<string, unknown>, string, string, string | null]> = [
      ["payment_intent.amount_capturable_updated", pi, "reserva.autorizada", "pi_1Falso", null],
      ["payment_intent.payment_failed", pi, "reserva.fallida", "pi_1Falso", null],
      ["payment_intent.succeeded", pi, "pago.capturado", "pi_1Falso", null],
      ["payment_intent.canceled", pi, "pago.anulado", "pi_1Falso", null],
      ["charge.refunded", cargo, "reembolso.creado", "pi_1Falso", null],
      ["charge.dispute.created", disputa, "contracargo.abierto", "pi_1Falso", "dp_1Falso"],
      ["charge.dispute.closed", { ...disputa, status: "won" }, "contracargo.cerrado", "pi_1Falso", "dp_1Falso"],
      ["account.updated", { id: "acct_1Falso", object: "account", charges_enabled: true }, "cuenta.actualizada", "acct_1Falso", null],
    ];
    for (const [tipoStripe, objeto, tipo, objetoId, contracargoId] of casos) {
      const r = resumirEventoStripe(evento(tipoStripe, objeto));
      assert.deepEqual(r, { eventoExternoId: "evt_1Falso", cuentaExternaId: "acct_1Falso", livemode: false,
        tipo, objetoId, contracargoId }, tipoStripe);
      // Solo campos minimos: nada del objeto (correo, nombre) en el resumen.
      assert.equal(JSON.stringify(r).includes("correo"), false);
    }
    // Un cargo con el PaymentIntent expandido tambien da su id.
    assert.equal(resumirEventoStripe(evento("charge.refunded", { ...cargo, payment_intent: pi }))?.objetoId, "pi_1Falso");
    assert.equal(resumirEventoStripe(evento("customer.created", { id: "cus_1Falso" })), null);
    assert.equal(resumirEventoStripe(evento("payment_intent.succeeded", pi, { account: undefined })), null);
    assert.equal(resumirEventoStripe(evento("charge.refunded", { ...cargo, payment_intent: null })), null);
    assert.equal(resumirEventoStripe(evento("payment_intent.succeeded", pi, { livemode: "false" })), null);
    assert.equal(resumirEventoStripe(null), null);
    assert.equal(resumirEventoStripe(evento("payment_intent.succeeded", pi, { livemode: true }))?.livemode, true);
  });

  await test("normalizar pagos de Stripe", () => {
    const autorizado = normalizarPagoStripe({
      ...pi, status: "requires_capture", amount_capturable: 15000, amount_received: 0, cancellation_reason: null,
      latest_charge: { id: "ch_1Falso", object: "charge", amount_refunded: 0,
        payment_method_details: { type: "card", card: { brand: "visa", last4: "4242", capture_before: 1766500000,
          three_d_secure: { result: "authenticated", version: "2.2.0" } } } },
    });
    assert.deepEqual(autorizado, { estado: "requiere_captura", capturable: 15000, capturado: 0, reembolsado: 0,
      tresDS: "authenticated", captureBefore: new Date(1766500000 * 1000).toISOString(), porVencimiento: false });

    const vencido = normalizarPagoStripe({ ...pi, status: "canceled", amount_capturable: 0, amount_received: 0,
      cancellation_reason: "automatic", latest_charge: { id: "ch_1Falso", amount_refunded: 0,
        payment_method_details: { card: { three_d_secure: null } } } });
    assert.equal(vencido.estado, "anulado");
    assert.equal(vencido.porVencimiento, true);
    assert.equal(vencido.tresDS, null);

    const reembolsoParcial = normalizarPagoStripe({ ...pi, status: "succeeded", amount_capturable: 0,
      amount_received: 15000, cancellation_reason: null,
      latest_charge: { id: "ch_1Falso", amount_refunded: 5000, payment_method_details: { card: {} } } });
    assert.deepEqual(reembolsoParcial, { estado: "capturado", capturable: 0, capturado: 15000, reembolsado: 5000,
      tresDS: null, captureBefore: null, porVencimiento: false });

    for (const status of ["requires_payment_method", "requires_confirmation", "requires_action", "processing"]) {
      assert.equal(normalizarPagoStripe({ ...pi, status, amount_capturable: 0, amount_received: 0, latest_charge: null }).estado,
        "requiere_pago");
    }
    // Sin expandir latest_charge no se puede saber lo reembolsado: no se adivina.
    assert.throws(() => normalizarPagoStripe({ ...pi, status: "succeeded", amount_capturable: 0, amount_received: 15000,
      latest_charge: "ch_1Falso" }), conCodigo("proveedor_no_disponible"));
    assert.throws(() => normalizarPagoStripe({ ...pi, status: "inventado", amount_capturable: 0, amount_received: 0 }),
      conCodigo("proveedor_no_disponible"));
    assert.throws(() => normalizarPagoStripe({ ...pi, amount_capturable: 1.5, amount_received: 0 }),
      conCodigo("proveedor_no_disponible"));
  });

  await test("normalizar contracargos y cuentas de Stripe", () => {
    const estados: Array<[string, string]> = [
      ["warning_needs_response", "abierto"], ["warning_under_review", "abierto"], ["needs_response", "abierto"],
      ["under_review", "abierto"], ["won", "ganado"], ["warning_closed", "ganado"], ["lost", "perdido"],
    ];
    for (const [status, estado] of estados) {
      assert.equal(normalizarContracargoStripe({ ...disputa, status }).estado, estado, status);
    }
    assert.deepEqual(
      normalizarContracargoStripe({ ...disputa, evidence_details: { due_by: 1766500000, has_evidence: false } }),
      { id: "dp_1Falso", monto: 15000, motivo: "product_not_received", estado: "abierto",
        fechaLimite: new Date(1766500000 * 1000).toISOString() },
    );
    assert.equal(normalizarContracargoStripe({ ...disputa, reason: "Texto Libre" }).motivo, "otro");
    assert.throws(() => normalizarContracargoStripe({ ...disputa, status: "inventado" }), conCodigo("proveedor_no_disponible"));

    assert.deepEqual(normalizarCuentaStripe({ id: "acct_1Falso", charges_enabled: true, requirements: { disabled_reason: null } }),
      { estado: "activa", puedeCobrar: true });
    assert.deepEqual(normalizarCuentaStripe({ id: "acct_1Falso", charges_enabled: false,
      requirements: { disabled_reason: "requirements.past_due" } }), { estado: "restringida", puedeCobrar: false });
    assert.deepEqual(normalizarCuentaStripe({ id: "acct_1Falso", charges_enabled: false, requirements: { disabled_reason: null } }),
      { estado: "pendiente", puedeCobrar: false });
  });

  await test("errores de Stripe", () => {
    // Forma de los errores de stripe@23.3.0: `type` es el nombre de la clase.
    assert.deepEqual(clasificarErrorStripe({ type: "StripeCardError", statusCode: 402, code: "card_declined",
      message: "Your card was declined." }), { resultado: "rechazo", codigo: "card_declined" });
    assert.deepEqual(clasificarErrorStripe({ type: "StripeInvalidRequestError", statusCode: 400,
      code: "payment_intent_unexpected_state" }), { resultado: "rechazo", codigo: "payment_intent_unexpected_state" });
    assert.deepEqual(clasificarErrorStripe({ type: "StripeInvalidRequestError", statusCode: 400, code: "Con Espacios" }),
      { resultado: "rechazo", codigo: "rechazo_proveedor" });
    assert.deepEqual(clasificarErrorStripe({ type: "StripeIdempotencyError", statusCode: 400 }),
      { resultado: "desconocido", codigo: "clave_en_uso" });
    assert.deepEqual(clasificarErrorStripe({ type: "StripeInvalidRequestError", statusCode: 409 }),
      { resultado: "desconocido", codigo: "clave_en_uso" });
    assert.deepEqual(clasificarErrorStripe({ type: "StripeAuthenticationError", statusCode: 401 }),
      { resultado: "desconocido", codigo: "llave_sin_permiso" });
    assert.deepEqual(clasificarErrorStripe({ type: "StripePermissionError", statusCode: 403 }),
      { resultado: "desconocido", codigo: "llave_sin_permiso" });
    for (const e of [{ type: "StripeConnectionError" }, { type: "StripeRateLimitError", statusCode: 429 },
      { type: "StripeAPIError", statusCode: 500 }, new TypeError("fetch failed"), null, "x"]) {
      assert.deepEqual(clasificarErrorStripe(e), { resultado: "desconocido", codigo: "proveedor_no_disponible" });
    }
  });

  console.log(`${pruebas} pruebas`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
