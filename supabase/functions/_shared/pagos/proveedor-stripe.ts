// Adaptador de Stripe para ProveedorPagos (solo Deno).
//
// Version fijada: stripe@23.3.0 (`npm view stripe version`, 16-dic-2026), que
// trae la API 2026-11-18.endive (Stripe.API_VERSION de ese SDK). En Deno el
// paquete resuelve su build "worker": fetch y SubtleCrypto, sin modulos de Node.
//
// Cargos directos en la cuenta conectada (`stripeAccount`), captura manual y
// claves de idempotencia = id de la operacion. Todo error pasa por
// clasificarErrorStripe; ningun mensaje del proveedor sale de aqui.
import Stripe from "npm:stripe@23.3.0";

import { normalizarContracargoStripe, normalizarCuentaStripe, normalizarPagoStripe } from "./eventos.ts";
import { parametrosDeMonto } from "./montos.ts";
import { clasificarErrorStripe } from "./stripe-errores.ts";
import {
  type ContracargoNormalizado,
  type CuentaNormalizada,
  ErrorPagos,
  type PagoNormalizado,
  type ProveedorPagos,
  type ResultadoOperacion,
} from "./tipos.ts";

export const API_VERSION_STRIPE = "2026-11-18.endive";

/**
 * Cuenta conectada que crea la plataforma (design sec. 7, C1): panel Express,
 * el vendedor paga las tarifas, Stripe absorbe los saldos negativos y recoge
 * los requisitos. Se confirma en sandbox y por escrito antes del piloto
 * (design sec. 11). Es la unica copia de esta configuracion.
 */
export const CONFIG_CUENTA_STRIPE = Object.freeze({
  country: "MX",
  controller: {
    fees: { payer: "account" },
    losses: { payments: "stripe" },
    requirement_collection: "stripe",
    stripe_dashboard: { type: "express" },
  },
  capabilities: {
    card_payments: { requested: true },
    transfers: { requested: true },
  },
} as const);

function caido(): ErrorPagos {
  return new ErrorPagos("proveedor_no_disponible", 502);
}

export function crearProveedorStripe(c: { secreta: string; webhook: string | null; fetch?: typeof fetch }): ProveedorPagos {
  const stripe = new Stripe(c.secreta, {
    apiVersion: API_VERSION_STRIPE,
    timeout: 10000,
    maxNetworkRetries: 1,
    telemetry: false,
    httpClient: Stripe.createFetchHttpClient(c.fetch),
  });
  const cripto = Stripe.createSubtleCryptoProvider();

  /** Operaciones de dinero: nunca lanzan, devuelven ResultadoOperacion. */
  async function operar(hacer: () => Promise<unknown>): Promise<ResultadoOperacion> {
    let pi: unknown;
    try {
      pi = await hacer();
    } catch (e) {
      return clasificarErrorStripe(e);
    }
    try {
      return { resultado: "ok", pago: normalizarPagoStripe(pi) };
    } catch {
      // El efecto ocurrio pero la respuesta no se pudo leer: se consulta despues.
      return { resultado: "desconocido", codigo: "proveedor_no_disponible" };
    }
  }

  async function leerPago(pagoId: string, cuentaId: string): Promise<PagoNormalizado> {
    const pi = await stripe.paymentIntents.retrieve(pagoId, { expand: ["latest_charge"] }, { stripeAccount: cuentaId });
    return normalizarPagoStripe(pi);
  }

  return {
    id: "stripe",

    async crearCuentaVendedor({ clave }): Promise<{ cuentaId: string }> {
      // Sin correo ni datos de la persona: Stripe los pide en su alta.
      try {
        const cuenta = await stripe.accounts.create({ ...CONFIG_CUENTA_STRIPE }, { idempotencyKey: clave });
        return { cuentaId: cuenta.id };
      } catch {
        throw caido();
      }
    },

    async enlaceAlta({ cuentaId, volverA, reintentarEn }): Promise<{ url: string }> {
      try {
        const enlace = await stripe.accountLinks.create({
          account: cuentaId,
          type: "account_onboarding",
          return_url: volverA,
          refresh_url: reintentarEn,
        });
        return { url: enlace.url };
      } catch {
        throw caido();
      }
    },

    async estadoCuenta(cuentaId): Promise<CuentaNormalizada> {
      try {
        return normalizarCuentaStripe(await stripe.accounts.retrieve(cuentaId));
      } catch {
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
        throw clasificarErrorStripe(e).resultado === "rechazo"
          ? new ErrorPagos("cobro_suspendido", 409)
          : caido();
      }
      if (typeof pi.client_secret !== "string" || pi.client_secret === "") throw caido();
      return { pagoId: pi.id, clientSecret: pi.client_secret };
    },

    capturar({ pagoId, cuentaId, monto, clave }) {
      return operar(() =>
        stripe.paymentIntents.capture(
          pagoId,
          { amount_to_capture: monto, expand: ["latest_charge"] },
          { stripeAccount: cuentaId, idempotencyKey: clave },
        )
      );
    },

    anular({ pagoId, cuentaId, clave }) {
      return operar(() =>
        stripe.paymentIntents.cancel(pagoId, { expand: ["latest_charge"] }, { stripeAccount: cuentaId, idempotencyKey: clave })
      );
    },

    async reembolsar({ pagoId, cuentaId, monto, clave }) {
      try {
        await stripe.refunds.create({ payment_intent: pagoId, amount: monto }, { stripeAccount: cuentaId, idempotencyKey: clave });
      } catch (e) {
        return clasificarErrorStripe(e);
      }
      // El reembolso existe; el pago se relee para registrar lo reembolsado.
      try {
        return { resultado: "ok", pago: await leerPago(pagoId, cuentaId) };
      } catch {
        return { resultado: "desconocido", codigo: "proveedor_no_disponible" };
      }
    },

    async consultarPago({ pagoId, cuentaId }): Promise<PagoNormalizado> {
      try {
        return await leerPago(pagoId, cuentaId);
      } catch {
        throw caido();
      }
    },

    async consultarContracargo({ contracargoId, cuentaId }): Promise<ContracargoNormalizado> {
      try {
        return normalizarContracargoStripe(await stripe.disputes.retrieve(contracargoId, {}, { stripeAccount: cuentaId }));
      } catch {
        throw caido();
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
