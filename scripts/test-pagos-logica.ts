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
import { clienteRpcDe, crearRpcFalso } from "../supabase/functions/_shared/pagos/rpc.ts";
import { crearProveedorFalso } from "../supabase/functions/_shared/pagos/proveedor-falso.ts";
import { debeConsultar, decidirPaso, ejecutarOperacion } from "../supabase/functions/_shared/pagos/ejecutar-operacion.ts";
import { procesarEvento } from "../supabase/functions/_shared/pagos/procesar-evento.ts";
import {
  type DatosOperacion,
  ErrorPagos,
  type EstadoOrden,
  type EventoNormalizado,
  type PagoNormalizado,
} from "../supabase/functions/_shared/pagos/tipos.ts";
import {
  EVENTOS_STRIPE,
  normalizarContracargosStripe,
  normalizarContracargoStripe,
  normalizarCuentaStripe,
  normalizarPagoStripe,
  resumirEventoStripe,
} from "../supabase/functions/_shared/pagos/eventos.ts";
import { clasificarErrorStripe, describirErrorStripe } from "../supabase/functions/_shared/pagos/stripe-errores.ts";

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
  await test("transiciones: 18 validas", () => {
    const esperadas: Array<[EstadoOrden, EstadoOrden]> = [
      ["pendiente_pago", "autorizada"], ["pendiente_pago", "expirada"], ["pendiente_pago", "cancelada"],
      ["autorizada", "captura_pendiente"], ["autorizada", "cancelada"], ["autorizada", "en_disputa"],
      ["captura_pendiente", "cobrada"], ["captura_pendiente", "captura_fallida"],
      ["captura_fallida", "captura_pendiente"], ["captura_fallida", "cancelada"], ["captura_fallida", "en_disputa"],
      ["cobrada", "en_disputa"], ["cobrada", "reembolsada"],
      ["en_disputa", "cobrada"], ["en_disputa", "captura_pendiente"], ["en_disputa", "cancelada"],
      ["en_disputa", "reembolsada"],
      // El banco rechazo despues la devolucion: vuelve a revision.
      ["reembolsada", "en_disputa"],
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
    assert.equal(validas, 18);
    for (const terminal of ["cancelada", "expirada"] as const) {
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
  const pi = { id: "pi_1Falso", object: "payment_intent", amount: 15000, currency: "mxn", status: "requires_capture",
    receipt_email: "comprador@correo.test" };
  const cargo = { id: "ch_1Falso", object: "charge", payment_intent: "pi_1Falso", amount_refunded: 5000,
    billing_details: { email: "comprador@correo.test", name: "Nombre" } };
  const reembolso = { id: "re_1Falso", object: "refund", payment_intent: "pi_1Falso", charge: "ch_1Falso", amount: 5000,
    status: "failed", failure_reason: "expired_or_canceled_card", metadata: { nota: "comprador@correo.test" } };
  const disputa = { id: "dp_1Falso", object: "dispute", payment_intent: "pi_1Falso", charge: "ch_1Falso",
    amount: 15000, status: "needs_response", reason: "product_not_received" };

  await test("eventos de Stripe: un resumen minimo por tipo", () => {
    const casos: Array<[string, Record<string, unknown>, string, string, string | null]> = [
      ["payment_intent.amount_capturable_updated", pi, "reserva.autorizada", "pi_1Falso", null],
      ["payment_intent.payment_failed", pi, "reserva.fallida", "pi_1Falso", null],
      ["payment_intent.succeeded", pi, "pago.capturado", "pi_1Falso", null],
      ["payment_intent.canceled", pi, "pago.anulado", "pi_1Falso", null],
      ["charge.refunded", cargo, "reembolso.creado", "pi_1Falso", null],
      ["refund.failed", reembolso, "reembolso.fallido", "pi_1Falso", null],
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
    // La lista es la de la guia de encendido: uno mas aqui es uno mas que activar en Stripe.
    assert.deepEqual([...EVENTOS_STRIPE].sort(), casos.map(([tipoStripe]) => tipoStripe).sort());
    assert.equal(EVENTOS_STRIPE.length, 9);
    assert.equal(resumirEventoStripe(evento("refund.failed", { ...reembolso, payment_intent: null })), null);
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

    // Con la lista de devoluciones a la mano, las que el banco rechazo o se cancelaron no cuentan como devueltas.
    const conDevoluciones = (refunds: unknown, amount_refunded = 15000) => normalizarPagoStripe({ ...pi, status: "succeeded",
      amount_capturable: 0, amount_received: 15000, cancellation_reason: null,
      latest_charge: { id: "ch_1Falso", amount_refunded, refunds, payment_method_details: { card: {} } } }).reembolsado;
    const listaDe = (...data: unknown[]) => ({ object: "list", has_more: false, data });
    assert.equal(conDevoluciones(listaDe({ ...reembolso, amount: 15000 })), 0);
    assert.equal(conDevoluciones(listaDe({ ...reembolso, amount: 10000 }, { ...reembolso, status: "succeeded" })), 5000);
    for (const [status, cuenta] of [["succeeded", 5000], ["pending", 5000], ["requires_action", 5000], [null, 5000], ["canceled", 0]] as const) {
      assert.equal(conDevoluciones(listaDe({ ...reembolso, status })), cuenta, `${status}`);
    }
    assert.equal(conDevoluciones(listaDe(), 0), 0);
    // Sin la lista, o si viene cortada, vale el total del cargo: no se adivina con una parte.
    for (const refunds of [undefined, null, { ...listaDe(reembolso), has_more: true }, { object: "list", has_more: false }]) {
      assert.equal(conDevoluciones(refunds, 7000), 7000);
    }
    for (const mala of [null, {}, { ...reembolso, amount: -1 }, { ...reembolso, amount: "5000" }]) {
      assert.throws(() => conDevoluciones(listaDe(mala)), conCodigo("proveedor_no_disponible"), JSON.stringify(mala));
    }

    for (const status of ["requires_payment_method", "requires_confirmation", "requires_action", "processing"]) {
      assert.equal(normalizarPagoStripe({ ...pi, status, amount_capturable: 0, amount_received: 0, latest_charge: null }).estado,
        "requiere_pago");
    }
    // Otra moneda (o ninguna) no se interpreta: solo se cobra en pesos.
    for (const currency of ["usd", undefined]) {
      assert.throws(() => normalizarPagoStripe({ ...pi, currency, status: "succeeded", amount_capturable: 0,
        amount_received: 15000, latest_charge: { id: "ch_1Falso", amount_refunded: 0 } }),
        conCodigo("proveedor_no_disponible"));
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
    // La lista de un pago: completa y toda de ese pago, de la mas vieja a la mas nueva; si no, nada.
    const lista = { object: "list", has_more: false, data: [{ ...disputa, id: "dp_2Falso", status: "won" }, disputa] };
    assert.deepEqual(normalizarContracargosStripe(lista, "pi_1Falso").map((c) => [c.id, c.estado]),
      [["dp_1Falso", "abierto"], ["dp_2Falso", "ganado"]]);
    assert.deepEqual(normalizarContracargosStripe({ ...lista, data: [] }, "pi_1Falso"), []);
    for (const mala of [null, [], {}, { ...lista, has_more: true }, { ...lista, has_more: undefined }, { ...lista, data: {} },
      { ...lista, data: [disputa, null] }, { ...lista, data: [{ ...disputa, payment_intent: "pi_2Falso" }] }]) {
      assert.throws(() => normalizarContracargosStripe(mala, "pi_1Falso"), conCodigo("proveedor_no_disponible"), JSON.stringify(mala));
    }

    assert.deepEqual(normalizarCuentaStripe({ id: "acct_1Falso", charges_enabled: true, requirements: { disabled_reason: null } }),
      { estado: "activa", puedeCobrar: true });
    assert.deepEqual(normalizarCuentaStripe({ id: "acct_1Falso", charges_enabled: false,
      requirements: { disabled_reason: "requirements.past_due" } }), { estado: "restringida", puedeCobrar: false });
    assert.deepEqual(normalizarCuentaStripe({ id: "acct_1Falso", charges_enabled: false, requirements: { disabled_reason: null } }),
      { estado: "pendiente", puedeCobrar: false });

    // Stripe pone el motivo desde que crea la cuenta, porque le faltan todos los datos: sin terminar el alta esta pendiente.
    const estadoDe = (details_submitted: boolean, disabled_reason: string | null, charges_enabled = false) =>
      normalizarCuentaStripe({ id: "acct_1Falso", charges_enabled, details_submitted, requirements: { disabled_reason } }).estado;
    assert.equal(estadoDe(false, "requirements.past_due"), "pendiente");
    assert.equal(estadoDe(false, null), "pendiente");
    assert.equal(estadoDe(false, "under_review"), "pendiente");
    // Con el alta terminada, el motivo la restringe.
    assert.equal(estadoDe(true, "requirements.past_due"), "restringida");
    assert.equal(estadoDe(true, "requirements.pending_verification"), "restringida");
    // Un rechazo no se arregla terminando el alta.
    assert.equal(estadoDe(false, "rejected.other"), "restringida");
    // Poder cobrar manda sobre todo lo demas.
    assert.equal(estadoDe(false, "requirements.past_due", true), "activa");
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

  await test("el registro de un error de Stripe no lleva su texto", () => {
    const rechazo = describirErrorStripe({ type: "StripeInvalidRequestError", statusCode: 400, param: "identity.country",
      requestId: "req_AbC123", message: "The key 'rk_test_XYZ' cannot...", headers: { "stripe-account": "acct_1" } });
    assert.deepEqual(rechazo, { tipo: "StripeInvalidRequestError", estado: 400, codigo: null,
      parametro: "identity.country", peticion: "req_AbC123" });
    // Un campo con otra forma no pasa: ni una llave en `code`, ni una frase en `param`.
    const raro = describirErrorStripe({ type: "Stripe Error 1", statusCode: "400", code: "rk_test_FALSO1234",
      param: "correo ana@example.com", requestId: "Bearer rk_test_1" });
    assert.deepEqual(raro, { tipo: null, estado: null, codigo: null, parametro: null, peticion: null });
    for (const v of ["rk_test_falso1234", "acct_1falso", "person_1falso", "pi_1falso",
      // Los de la API v2 en modo de prueba llevan `test` en medio.
      "person_test_61falso", "acct_test_1falso",
      // Con algo pegado detras, o sin ningun numero, siguen siendo identificadores.
      "cus_FalsoSinNumeros", "acct_1falso.capabilities", "person_1falso[verification]", "pi_1falso_secret_falso"]) {
      const d = describirErrorStripe({ code: v, param: v });
      assert.deepEqual([d.codigo, d.parametro], [null, null], v);
    }
    // Un codigo que empieza como un id no es un id.
    assert.equal(describirErrorStripe({ code: "person_percent_ownership_invalid" }).codigo, "person_percent_ownership_invalid");
    // Los codigos de la v2 pasan de 64 letras y llegan enteros; el que se guarda en la base no cambia.
    const largo = "account_controller_express_dash_without_application_losses_or_fees";
    const conLargo = { type: "StripeInvalidRequestError", statusCode: 400, code: largo };
    assert.equal(describirErrorStripe(conLargo).codigo, largo);
    assert.deepEqual(clasificarErrorStripe(conLargo), { resultado: "rechazo", codigo: "rechazo_proveedor" });
    // Un error que no es de Stripe deja solo el nombre de su clase.
    assert.deepEqual(describirErrorStripe(new TypeError("fetch failed: https://...")),
      { tipo: "TypeError", estado: null, codigo: null, parametro: null, peticion: null });
    for (const e of [null, undefined, "rk_test_1", 7]) {
      assert.deepEqual(describirErrorStripe(e), { tipo: null, estado: null, codigo: null, parametro: null, peticion: null });
    }
  });

  // ---------------------------------------------------------------- T-12
  const OP = "30000000-0000-4000-8000-000000000001";
  const ORDEN = "40000000-0000-4000-8000-000000000001";
  const EV = "50000000-0000-4000-8000-000000000001";
  const pagoBase = (p: Partial<PagoNormalizado> = {}): PagoNormalizado => ({ estado: "requiere_captura",
    capturable: 15000, capturado: 0, reembolsado: 0, tresDS: "authenticated", captureBefore: null, porVencimiento: false, ...p });
  const opBase = (o: Partial<DatosOperacion> = {}): DatosOperacion => ({ operacion_id: OP, tipo: "capturar",
    estado: "pendiente", monto: 15000, intentos: 0, creada_at: new Date().toISOString(), orden_id: ORDEN,
    proveedor: "falso", cuenta_externa_id: "acct_falso_B", pago_externo_id: "pi_falso_B", monto_capturado: 0,
    monto_reembolsado: 0, ...o });

  /** RPC de servicio con una operacion en memoria que sigue las reglas de registrar_resultado_operacion. */
  function rpcDeOperacion(op: DatosOperacion) {
    let estadoOrden: EstadoOrden = op.tipo === "capturar" ? "captura_pendiente" : "cancelada";
    return crearRpcFalso({
      pagos_datos_operacion: () => ({ ...op }),
      registrar_resultado_operacion: (a) => {
        let alerta: string | null = null;
        if (op.estado === "pendiente") {
          if (a.p_resultado === "ok") {
            assert.ok(a.p_pago, "ok exige p_pago");
            op.estado = "ok";
            if (op.tipo === "capturar") estadoOrden = "cobrada";
          } else if (a.p_resultado === "rechazo") {
            op.estado = "fallo";
            if (op.tipo === "capturar") { estadoOrden = "captura_fallida"; alerta = "captura_fallida"; }
          } else {
            op.intentos++;
          }
        }
        return { estado_orden: estadoOrden, estado_operacion: op.estado, alerta };
      },
    });
  }

  await test("decidirPaso: tabla completa", () => {
    const filas: Array<[DatosOperacion["tipo"], Partial<PagoNormalizado>, string]> = [
      ["capturar", { estado: "capturado" }, "ok"],
      ["capturar", { estado: "requiere_captura" }, "llamar"],
      ["capturar", { estado: "anulado" }, "rechazo"],
      ["capturar", { estado: "requiere_pago" }, "rechazo"],
      ["anular", { estado: "anulado" }, "ok"],
      ["anular", { estado: "requiere_captura" }, "llamar"],
      ["anular", { estado: "requiere_pago" }, "llamar"],
      ["anular", { estado: "capturado" }, "rechazo"],
      ["reembolsar", { estado: "capturado", capturado: 15000, reembolsado: 15000 }, "ok"],
      ["reembolsar", { estado: "capturado", capturado: 15000, reembolsado: 0 }, "llamar"],
      ["reembolsar", { estado: "anulado", reembolsado: 0 }, "rechazo"],
    ];
    for (const [tipo, pago, esperado] of filas) {
      const paso = decidirPaso(opBase({ tipo }), pagoBase(pago));
      const obtenido = paso.hacer === "llamar" ? "llamar" : paso.resultado;
      assert.equal(obtenido, esperado, `${tipo} + ${pago.estado}`);
    }
    // Reembolso parcial previo: cuenta lo ya reembolsado de la orden.
    const parcial = opBase({ tipo: "reembolsar", monto: 5000, monto_reembolsado: 5000 });
    assert.equal(decidirPaso(parcial, pagoBase({ estado: "capturado", capturado: 15000, reembolsado: 5000 })).hacer, "llamar");
    assert.equal((decidirPaso(parcial, pagoBase({ estado: "capturado", capturado: 15000, reembolsado: 10000 })) as any).resultado, "ok");
    for (const tipo of ["capturar", "anular", "reembolsar"] as const) {
      assert.deepEqual(decidirPaso(opBase({ tipo }), null), { hacer: "llamar" });
    }
    assert.throws(() => decidirPaso(opBase({ tipo: "reservar" }), null), conCodigo("operacion_no_disponible"));
    const ahora = new Date("2026-12-16T12:00:00Z");
    assert.equal(debeConsultar(opBase({ creada_at: "2026-12-16T11:00:00Z" }), ahora), false);
    assert.equal(debeConsultar(opBase({ creada_at: "2026-12-16T11:00:00Z", intentos: 1 }), ahora), true);
    assert.equal(debeConsultar(opBase({ creada_at: "2026-12-15T15:59:00Z" }), ahora), true);
  });

  await test("ejecutar: primera vez llama con la clave de la operacion", async () => {
    const proveedor = crearProveedorFalso();
    proveedor.fijarPago("pi_falso_B", pagoBase());
    const rpc = rpcDeOperacion(opBase());
    const r = await ejecutarOperacion({ rpc, proveedor }, OP);
    assert.deepEqual(r, { estado_orden: "cobrada", estado_operacion: "ok", alerta: null });
    const capturas = proveedor.llamadas.filter((l) => l.metodo === "capturar");
    assert.equal(capturas.length, 1);
    assert.equal(capturas[0]?.clave, OP);
    assert.equal(proveedor.llamadas.some((l) => l.metodo === "consultarPago"), false);
    const reg = rpc.llamadas.find((l) => l.funcion === "registrar_resultado_operacion");
    assert.equal(reg?.args.p_resultado, "ok");
    assert.equal((reg?.args.p_pago as PagoNormalizado).estado, "capturado");
  });

  await test("captura con timeout tras capturar no cobra dos veces", async () => {
    const proveedor = crearProveedorFalso();
    proveedor.fijarPago("pi_falso_B", pagoBase());
    proveedor.programar("capturar", "desconocido_tras_efecto");
    const op = opBase();
    const rpc = rpcDeOperacion(op);
    const primera = await ejecutarOperacion({ rpc, proveedor }, OP);
    assert.equal(primera.estado_operacion, "pendiente");
    assert.equal(primera.estado_orden, "captura_pendiente");
    assert.equal(rpc.llamadas.at(-1)?.args.p_resultado, "desconocido");
    assert.equal(op.intentos, 1);
    // Segunda corrida (el trabajador): consulta, ve capturado y registra ok sin llamar a capturar.
    const segunda = await ejecutarOperacion({ rpc, proveedor }, OP);
    assert.deepEqual(segunda, { estado_orden: "cobrada", estado_operacion: "ok", alerta: null });
    assert.equal(proveedor.llamadas.filter((l) => l.metodo === "capturar").length, 1);
    assert.equal(proveedor.llamadas.filter((l) => l.metodo === "consultarPago").length, 1);
    assert.equal(proveedor.pago("pi_falso_B")?.capturado, 15000);
  });

  await test("ejecutar: operacion que no esta pendiente no llama", async () => {
    const proveedor = crearProveedorFalso();
    proveedor.fijarPago("pi_falso_B", pagoBase({ estado: "capturado", capturado: 15000, capturable: 0 }));
    const rpc = rpcDeOperacion(opBase({ estado: "ok" }));
    const r = await ejecutarOperacion({ rpc, proveedor }, OP);
    assert.equal(r.estado_operacion, "ok");
    assert.equal(proveedor.llamadas.length, 0);
  });

  await test("ejecutar: rechazos, avisos y proveedor caido", async () => {
    // Rechazo definitivo: captura_fallida, alerta y aviso con ids internos.
    const proveedor = crearProveedorFalso();
    proveedor.fijarPago("pi_falso_B", pagoBase());
    proveedor.programar("capturar", "rechazo");
    const avisos: Array<[string, Record<string, string>]> = [];
    const r = await ejecutarOperacion({ rpc: rpcDeOperacion(opBase()), proveedor, avisar: (a, ids) => avisos.push([a, ids]) }, OP);
    assert.deepEqual(r, { estado_orden: "captura_fallida", estado_operacion: "fallo", alerta: "captura_fallida" });
    assert.deepEqual(avisos, [["captura_fallida", { orden_id: ORDEN, operacion_id: OP }]]);

    // Consulta caida en un reintento: sigue pendiente y no llama a capturar.
    const p2 = crearProveedorFalso();
    p2.fijarPago("pi_falso_B", pagoBase());
    p2.programar("consultarPago", "desconocido");
    const op2 = opBase({ intentos: 2 });
    const r2 = await ejecutarOperacion({ rpc: rpcDeOperacion(op2), proveedor: p2 }, OP);
    assert.equal(r2.estado_operacion, "pendiente");
    assert.equal(op2.intentos, 3);
    assert.equal(p2.llamadas.some((l) => l.metodo === "capturar"), false);

    // Anular sin pago externo no llama al proveedor.
    const p3 = crearProveedorFalso();
    const rpc3 = rpcDeOperacion(opBase({ tipo: "anular", pago_externo_id: null }));
    await ejecutarOperacion({ rpc: rpc3, proveedor: p3 }, OP);
    assert.equal(p3.llamadas.length, 0);
    assert.equal(rpc3.llamadas.at(-1)?.args.p_resultado, "rechazo");

    // Reservar no se ejecuta aqui.
    await assert.rejects(ejecutarOperacion({ rpc: rpcDeOperacion(opBase({ tipo: "reservar" })), proveedor: p3 }, OP),
      conCodigo("operacion_no_disponible"));
  });

  const pendiente = (o: Partial<Parameters<typeof procesarEvento>[1]> = {}) => ({ id: EV, proveedor: "falso" as const,
    tipo: "reserva.autorizada" as const, cuenta_externa_id: "acct_falso_B", objeto_id: "pi_falso_B", contracargo_id: null, ...o });

  await test("procesar: evento antes que la orden queda pendiente", async () => {
    const proveedor = crearProveedorFalso();
    proveedor.fijarPago("pi_falso_B", pagoBase());
    let existe = false;
    const rpc = crearRpcFalso({
      aplicar_evento_pago: () => existe
        ? { aplicado: true, motivo: null, orden_id: ORDEN, estado: "autorizada", alerta: null }
        : { aplicado: false, motivo: "orden_no_encontrada", orden_id: null, estado: null, alerta: null },
      pagos_marcar_evento: () => null,
    });
    assert.equal(await procesarEvento({ rpc, proveedor }, pendiente()), "pendiente");
    assert.deepEqual(rpc.llamadas.at(-1), { funcion: "pagos_marcar_evento",
      args: { p_evento_id: EV, p_procesado: false, p_error: "orden_no_encontrada" } });
    existe = true;
    assert.equal(await procesarEvento({ rpc, proveedor }, pendiente()), "procesado");
    assert.deepEqual(rpc.llamadas.at(-1)?.args, { p_evento_id: EV, p_procesado: true, p_error: null });

    // Repetido tambien se da por procesado; proveedor caido lo deja pendiente.
    const rpc2 = crearRpcFalso({
      aplicar_evento_pago: () => ({ aplicado: false, motivo: "repetido", orden_id: ORDEN, estado: "autorizada", alerta: null }),
      pagos_marcar_evento: () => null,
    });
    assert.equal(await procesarEvento({ rpc: rpc2, proveedor }, pendiente()), "procesado");
    proveedor.programar("consultarPago", "desconocido");
    assert.equal(await procesarEvento({ rpc: rpc2, proveedor }, pendiente()), "pendiente");
    assert.equal(rpc2.llamadas.at(-1)?.args.p_error, "proveedor_no_disponible");
  });

  await test("procesar: usa el pago releido, no el del evento", async () => {
    const proveedor = crearProveedorFalso();
    proveedor.fijarPago("pi_falso_B", pagoBase({ capturable: 1000 }));
    const avisos: string[] = [];
    const rpc = crearRpcFalso({
      aplicar_evento_pago: () => ({ aplicado: true, motivo: null, orden_id: ORDEN, estado: "cancelada", alerta: "inconsistencia" }),
      pagos_marcar_evento: () => null,
    });
    await procesarEvento({ rpc, proveedor, avisar: (a) => avisos.push(a) }, pendiente());
    const enviado = rpc.llamadas.find((l) => l.funcion === "aplicar_evento_pago")?.args.p_evento as EventoNormalizado;
    assert.equal(enviado.pago?.capturable, 1000);
    // Con el id de su fila del buzon, la base lo aplica una sola vez.
    assert.deepEqual({ ...enviado, pago: null }, { eventoId: EV, tipo: "reserva.autorizada", proveedor: "falso",
      cuentaExternaId: "acct_falso_B", pagoExternoId: "pi_falso_B", pago: null, contracargo: null, cuenta: null });
    assert.deepEqual(avisos, ["inconsistencia"]);

    // Contracargos y cuentas se releen con su propio metodo.
    proveedor.fijarContracargo("dp_falso", { id: "dp_falso", monto: 15000, motivo: "fraudulent", estado: "perdido", fechaLimite: null });
    await procesarEvento({ rpc, proveedor }, pendiente({ tipo: "contracargo.cerrado", contracargo_id: "dp_falso" }));
    const cc = rpc.llamadas.filter((l) => l.funcion === "aplicar_evento_pago").at(-1)?.args.p_evento as EventoNormalizado;
    assert.equal(cc.eventoId, EV);
    assert.equal(cc.contracargo?.estado, "perdido");
    assert.equal(cc.pagoExternoId, "pi_falso_B");
    proveedor.fijarCuenta("acct_falso_B", { estado: "restringida", puedeCobrar: false });
    await procesarEvento({ rpc, proveedor }, pendiente({ tipo: "cuenta.actualizada", objeto_id: "acct_falso_B" }));
    const cu = rpc.llamadas.filter((l) => l.funcion === "aplicar_evento_pago").at(-1)?.args.p_evento as EventoNormalizado;
    assert.equal(cu.eventoId, EV);
    assert.deepEqual(cu.cuenta, { estado: "restringida", puedeCobrar: false });
    assert.equal(cu.pagoExternoId, null);
  });

  await test("proveedor falso: misma clave, mismo PaymentIntent", async () => {
    const proveedor = crearProveedorFalso();
    const a = await proveedor.crearReserva({ ordenId: ORDEN, cuentaId: "acct_falso_B", monto: 15000, comision: 0, clave: OP });
    const b = await proveedor.crearReserva({ ordenId: ORDEN, cuentaId: "acct_falso_B", monto: 15000, comision: 0, clave: OP });
    assert.deepEqual(a, b);
    const c = await proveedor.crearReserva({ ordenId: ORDEN, cuentaId: "acct_falso_B", monto: 15000, comision: 0,
      clave: "30000000-0000-4000-8000-000000000002" });
    assert.notEqual(c.pagoId, a.pagoId);
    proveedor.programar("crearReserva", "desconocido");
    await assert.rejects(proveedor.crearReserva({ ordenId: ORDEN, cuentaId: "acct_falso_B", monto: 15000, comision: 0,
      clave: "30000000-0000-4000-8000-000000000003" }), conCodigo("proveedor_no_disponible"));
    await assert.rejects(proveedor.verificarWebhook("{}", "otra"), conCodigo("firma_invalida"));
    assert.deepEqual(await proveedor.verificarWebhook('{"id":"evt_x"}', "firma-falsa-valida"), { id: "evt_x" });
    const cuenta1 = await proveedor.crearCuentaVendedor({ userId: "u", clave: "cuenta-fila-0" });
    const cuenta2 = await proveedor.crearCuentaVendedor({ userId: "u", clave: "cuenta-fila-0" });
    assert.equal(cuenta1.cuentaId, cuenta2.cuentaId);
  });

  await test("proveedor falso: las disputas de un pago, sin las de otro, y con fallo programable", async () => {
    const proveedor = crearProveedorFalso();
    const cc = { id: "dp_falso", monto: 15000, motivo: "fraudulent", estado: "abierto", fechaLimite: null } as const;
    const deEse = { pagoId: "pi_falso", cuentaId: "acct_falso_B" };
    assert.deepEqual(await proveedor.listarContracargos(deEse), []);
    proveedor.fijarContracargo("dp_falso", cc, "pi_falso");
    proveedor.fijarContracargo("dp_de_otro", { ...cc, id: "dp_de_otro" }, "pi_de_otro");
    proveedor.fijarContracargo("dp_sin_pago", { ...cc, id: "dp_sin_pago" });
    assert.deepEqual(await proveedor.listarContracargos(deEse), [cc]);
    // Al cambiar de estado sigue siendo de su pago.
    proveedor.fijarContracargo("dp_falso", { ...cc, estado: "ganado" });
    assert.deepEqual((await proveedor.listarContracargos(deEse)).map((c) => c.estado), ["ganado"]);
    proveedor.programar("listarContracargos", "desconocido");
    await assert.rejects(proveedor.listarContracargos(deEse), conCodigo("proveedor_no_disponible"));
  });

  console.log(`${pruebas} pruebas`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
