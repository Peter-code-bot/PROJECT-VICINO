// Adaptador de Stripe para ProveedorPagos (solo Deno).
//
// Version fijada: stripe@23.3.0 (`npm view stripe version`, 16-dic-2026), que
// trae la API 2026-11-18.endive (Stripe.API_VERSION de ese SDK). En Deno el
// paquete resuelve su build "worker": fetch y SubtleCrypto, sin modulos de Node.
//
// Cargos directos en la cuenta conectada (`stripeAccount`), captura manual y
// claves de idempotencia = id de la operacion. Todo error pasa por
// clasificarErrorStripe; ningun mensaje del proveedor sale de aqui. Al registro
// de la funcion va que operacion fallo y el id de la peticion, para buscarla en Stripe.
import Stripe from "npm:stripe@23.3.0";

import {
  normalizarContracargosStripe,
  normalizarContracargoStripe,
  normalizarCuentaStripe,
  normalizarPagoStripe,
} from "./eventos.ts";
import { parametrosDeMonto } from "./montos.ts";
import { clasificarErrorStripe, describirErrorStripe } from "./stripe-errores.ts";
import {
  type ContracargoNormalizado,
  type CuentaNormalizada,
  CuentaSinAcceso,
  ErrorPagos,
  type PagoNormalizado,
  type ProveedorPagos,
  type ResultadoOperacion,
} from "./tipos.ts";

export const API_VERSION_STRIPE = "2026-11-18.endive";

/**
 * Cuenta conectada que crea la plataforma (design sec. 7, C1): panel Express,
 * el vendedor paga las tarifas, Stripe absorbe los saldos negativos y recoge
 * los requisitos. Es la API v2 de cuentas: a una plataforma nueva Stripe le
 * contesta 400 en `POST /v1/accounts` (modo de prueba, 22-dic-2026), y su cambio
 * 2026-11-18.endive admite esta combinacion en v2, solo con cargos directos.
 * Quien recoge los requisitos no se manda: Stripe lo deduce. Quien paga la tarifa
 * y quien cubre las perdidas no se pueden cambiar en una cuenta ya creada. Si esto
 * cambia, cambia tambien la clave de idempotencia: la v2 la recuerda 30 dias y
 * contesta 409 si llega con otros datos. Se confirma en sandbox y por escrito
 * antes del piloto (design sec. 11). Es la unica copia de esta configuracion.
 */
export const CONFIG_CUENTA_STRIPE = Object.freeze({
  dashboard: "express",
  identity: { country: "MX" },
  defaults: { responsibilities: { fees_collector: "stripe", losses_collector: "stripe" } },
  configuration: { merchant: { capabilities: { card_payments: { requested: true } } } },
} as const);

function caido(): ErrorPagos {
  return new ErrorPagos("proveedor_no_disponible", 502);
}

/** Al leer un pago o sus disputas: solo el 403 `account_invalid` es de la cuenta. Todo lo demas es lo de siempre. */
function alLeer(e: unknown): ErrorPagos {
  const { estado, codigo } = describirErrorStripe(e);
  return estado === 403 && codigo === "account_invalid" ? new CuentaSinAcceso() : caido();
}

export function crearProveedorStripe(c: {
  secreta: string;
  webhook: string | null;
  fetch?: typeof fetch;
  registrar?: (linea: string) => void;
}): ProveedorPagos {
  const stripe = new Stripe(c.secreta, {
    apiVersion: API_VERSION_STRIPE,
    timeout: 10000,
    maxNetworkRetries: 1,
    telemetry: false,
    httpClient: Stripe.createFetchHttpClient(c.fetch),
  });
  const cripto = Stripe.createSubtleCryptoProvider();
  const registrar = c.registrar ?? ((linea: string) => console.error(linea));

  /** Una linea por fallo en el registro de la funcion: sin ella, un alta rechazada no deja rastro. */
  function anotar(operacion: string, e: unknown): void {
    registrar(JSON.stringify({ evento: "pagos.proveedor", operacion, ...describirErrorStripe(e) }));
  }

  /** Operaciones de dinero: nunca lanzan, devuelven ResultadoOperacion. */
  async function operar(operacion: string, hacer: () => Promise<unknown>): Promise<ResultadoOperacion> {
    let pi: unknown;
    try {
      pi = await hacer();
    } catch (e) {
      anotar(operacion, e);
      return clasificarErrorStripe(e);
    }
    try {
      return { resultado: "ok", pago: normalizarPagoStripe(pi) };
    } catch (e) {
      // El efecto ocurrio pero la respuesta no se pudo leer: se consulta despues.
      anotar(operacion, e);
      return { resultado: "desconocido", codigo: "proveedor_no_disponible" };
    }
  }

  async function leerPago(pagoId: string, cuentaId: string): Promise<PagoNormalizado> {
    const pi = await stripe.paymentIntents.retrieve(pagoId, { expand: ["latest_charge", "latest_charge.refunds"] }, {
      stripeAccount: cuentaId,
    });
    return normalizarPagoStripe(pi);
  }

  return {
    id: "stripe",

    async crearCuentaVendedor({ clave }): Promise<{ cuentaId: string }> {
      // Sin correo ni datos de la persona: Stripe los pide en su alta.
      try {
        const cuenta = await stripe.v2.core.accounts.create({ ...CONFIG_CUENTA_STRIPE }, { idempotencyKey: clave });
        return { cuentaId: cuenta.id };
      } catch (e) {
        anotar("crear_cuenta", e);
        throw caido();
      }
    },

    async enlaceAlta({ cuentaId, volverA, reintentarEn }): Promise<{ url: string }> {
      try {
        const enlace = await stripe.v2.core.accountLinks.create({
          account: cuentaId,
          use_case: {
            type: "account_onboarding",
            account_onboarding: { return_url: volverA, refresh_url: reintentarEn },
          },
        });
        return { url: enlace.url };
      } catch (e) {
        anotar("enlace_alta", e);
        throw caido();
      }
    },

    async estadoCuenta(cuentaId): Promise<CuentaNormalizada> {
      try {
        // La v1 lee tambien las cuentas creadas con la v2, y es la que da `charges_enabled`.
        return normalizarCuentaStripe(await stripe.accounts.retrieve(cuentaId));
      } catch (e) {
        anotar("estado_cuenta", e);
        throw caido();
      }
    },

    async crearReserva({ ordenId, cuentaId, monto, comision, clave }) {
      const montos = parametrosDeMonto({ monto, comision });
      let pi: Awaited<ReturnType<typeof stripe.paymentIntents.create>>;
      try {
        pi = await stripe.paymentIntents.create(
          {
            ...montos,
            currency: "mxn",
            capture_method: "manual",
            // Solo tarjeta. La API 2026-11-18.endive (stripe@23) quito `payment_method_types`
            // de PaymentIntentCreateParams; su reemplazo es `allowed_payment_method_types`.
            allowed_payment_method_types: ["card"],
            payment_method_options: { card: { request_three_d_secure: "any" } },
            // Solo informativo: los eventos se asocian por pago y cuenta, nunca por metadata (I4).
            metadata: { orden_id: ordenId },
          },
          { stripeAccount: cuentaId, idempotencyKey: clave },
        );
      } catch (e) {
        anotar("crear_reserva", e);
        throw clasificarErrorStripe(e).resultado === "rechazo"
          ? new ErrorPagos("cobro_suspendido", 409)
          : caido();
      }
      if (typeof pi.client_secret !== "string" || pi.client_secret === "") {
        const e = caido();
        anotar("crear_reserva", e);
        throw e;
      }
      return { pagoId: pi.id, clientSecret: pi.client_secret };
    },

    capturar({ pagoId, cuentaId, monto, clave }) {
      return operar("capturar", () =>
        stripe.paymentIntents.capture(
          pagoId,
          { amount_to_capture: monto, expand: ["latest_charge"] },
          { stripeAccount: cuentaId, idempotencyKey: clave },
        )
      );
    },

    anular({ pagoId, cuentaId, clave }) {
      return operar("anular", () =>
        stripe.paymentIntents.cancel(pagoId, { expand: ["latest_charge"] }, { stripeAccount: cuentaId, idempotencyKey: clave })
      );
    },

    async reembolsar({ pagoId, cuentaId, monto, clave }) {
      let devolucion: Awaited<ReturnType<typeof stripe.refunds.create>>;
      try {
        devolucion = await stripe.refunds.create({ payment_intent: pagoId, amount: monto }, { stripeAccount: cuentaId, idempotencyKey: clave });
      } catch (e) {
        anotar("reembolsar", e);
        return clasificarErrorStripe(e);
      }
      // Tambien puede nacer rechazado, sin lanzar.
      if (devolucion.status === "failed" || devolucion.status === "canceled") {
        const error = { type: "StripeInvalidRequestError", code: devolucion.failure_reason };
        anotar("reembolsar", error);
        return clasificarErrorStripe(error);
      }
      // El reembolso existe; el pago se relee para registrar lo reembolsado.
      try {
        return { resultado: "ok", pago: await leerPago(pagoId, cuentaId) };
      } catch (e) {
        anotar("consultar_pago", e);
        return { resultado: "desconocido", codigo: "proveedor_no_disponible" };
      }
    },

    async consultarPago({ pagoId, cuentaId }): Promise<PagoNormalizado> {
      try {
        return await leerPago(pagoId, cuentaId);
      } catch (e) {
        anotar("consultar_pago", e);
        throw alLeer(e);
      }
    },

    async consultarContracargo({ contracargoId, cuentaId }): Promise<ContracargoNormalizado> {
      try {
        return normalizarContracargoStripe(await stripe.disputes.retrieve(contracargoId, {}, { stripeAccount: cuentaId }));
      } catch (e) {
        anotar("consultar_contracargo", e);
        throw caido();
      }
    },

    async listarContracargos({ pagoId, cuentaId }): Promise<ContracargoNormalizado[]> {
      try {
        // 100 es lo mas que da por pagina; un pago con mas disputas no se lee a medias.
        const lista = await stripe.disputes.list({ payment_intent: pagoId, limit: 100 }, { stripeAccount: cuentaId });
        return normalizarContracargosStripe(lista, pagoId);
      } catch (e) {
        anotar("listar_contracargos", e);
        throw alLeer(e);
      }
    },

    async verificarWebhook(cuerpo, firma): Promise<unknown> {
      if (!c.webhook || !firma) throw new ErrorPagos("firma_invalida", 400);
      try {
        return await stripe.webhooks.constructEventAsync(cuerpo, firma, c.webhook, undefined, cripto);
      } catch {
        throw new ErrorPagos("firma_invalida", 400);
      }
    },
  };
}
