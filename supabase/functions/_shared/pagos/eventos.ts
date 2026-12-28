// Normalizacion de objetos de Stripe (eventos, PaymentIntent, Dispute, Account)
// a los tipos del contrato. Modulo puro: solo lee campos, sin SDK. Campos
// confirmados contra los tipos de stripe@23.3.0 (API 2026-11-18.endive).
// Nada de aqui copia correo, nombre, tarjeta ni mensajes del proveedor.
import {
  type ContracargoNormalizado,
  type CuentaNormalizada,
  ErrorPagos,
  type PagoNormalizado,
  type ResumenEvento,
  type TipoEvento,
} from "./tipos.ts";

type Objeto = Record<string, unknown>;

function esObjeto(v: unknown): v is Objeto {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

const ID = /^[A-Za-z0-9_]{1,255}$/;

function id(v: unknown): string | null {
  if (typeof v === "string" && ID.test(v)) return v;
  // Un campo expandido trae el objeto en vez del id.
  if (esObjeto(v) && typeof v.id === "string" && ID.test(v.id)) return v.id;
  return null;
}

function entero(v: unknown): number | null {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;
}

function segundosAIso(v: unknown): string | null {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? new Date(v * 1000).toISOString() : null;
}

/** Respuesta del proveedor que no se puede leer: se trata como proveedor caido. */
function ilegible(): ErrorPagos {
  return new ErrorPagos("proveedor_no_disponible", 502);
}

const TIPOS_PAYMENT_INTENT: Readonly<Record<string, TipoEvento>> = Object.freeze({
  "payment_intent.amount_capturable_updated": "reserva.autorizada",
  "payment_intent.payment_failed": "reserva.fallida",
  "payment_intent.succeeded": "pago.capturado",
  "payment_intent.canceled": "pago.anulado",
});

/** Tipos de evento de Stripe que se registran (los demas se ignoran con 200). */
export const EVENTOS_STRIPE: readonly string[] = Object.freeze([
  ...Object.keys(TIPOS_PAYMENT_INTENT),
  "charge.refunded",
  // Un reembolso ya aceptado puede fallar dias despues (docs.stripe.com/refunds). `charge.refund.updated` es el aviso
  // viejo, y solo de algunos medios de pago.
  "refund.failed",
  "charge.dispute.created",
  "charge.dispute.closed",
  "account.updated",
]);

/**
 * Evento de Connect -> los campos minimos del buzon. `null` si el tipo no
 * interesa, si no trae `account` (no es de una cuenta conectada) o si le falta
 * el objeto. Nunca copia el objeto.
 */
export function resumirEventoStripe(evento: unknown): ResumenEvento | null {
  if (!esObjeto(evento)) return null;
  const eventoExternoId = id(evento.id);
  const cuentaExternaId = typeof evento.account === "string" ? id(evento.account) : null;
  const livemode = evento.livemode;
  const tipoStripe = evento.type;
  const datos = esObjeto(evento.data) ? evento.data : null;
  const objeto = datos && esObjeto(datos.object) ? datos.object : null;
  if (!eventoExternoId || !cuentaExternaId || typeof livemode !== "boolean" || typeof tipoStripe !== "string" || !objeto) {
    return null;
  }
  const base = { eventoExternoId, cuentaExternaId, livemode };

  const tipoPi = TIPOS_PAYMENT_INTENT[tipoStripe];
  if (tipoPi !== undefined) {
    const objetoId = id(objeto.id);
    return objetoId ? { ...base, tipo: tipoPi, objetoId, contracargoId: null } : null;
  }
  switch (tipoStripe) {
    case "charge.refunded": {
      const objetoId = id(objeto.payment_intent);
      return objetoId ? { ...base, tipo: "reembolso.creado", objetoId, contracargoId: null } : null;
    }
    case "refund.failed": {
      // El objeto es el reembolso; lo que se relee es su pago.
      const objetoId = id(objeto.payment_intent);
      return objetoId ? { ...base, tipo: "reembolso.fallido", objetoId, contracargoId: null } : null;
    }
    case "charge.dispute.created":
    case "charge.dispute.closed": {
      const objetoId = id(objeto.payment_intent);
      const contracargoId = id(objeto.id);
      if (!objetoId || !contracargoId) return null;
      const tipo: TipoEvento = tipoStripe === "charge.dispute.created" ? "contracargo.abierto" : "contracargo.cerrado";
      return { ...base, tipo, objetoId, contracargoId };
    }
    case "account.updated": {
      const objetoId = id(objeto.id);
      return objetoId ? { ...base, tipo: "cuenta.actualizada", objetoId, contracargoId: null } : null;
    }
    default:
      return null;
  }
}

const ESTADOS_PAGO: Readonly<Record<string, PagoNormalizado["estado"]>> = Object.freeze({
  requires_payment_method: "requiere_pago",
  requires_confirmation: "requiere_pago",
  requires_action: "requiere_pago",
  processing: "requiere_pago",
  requires_capture: "requiere_captura",
  succeeded: "capturado",
  canceled: "anulado",
});

/**
 * Lo devuelto de un cargo. Con la lista completa de sus reembolsos (`latest_charge.refunds` expandido) no cuentan los que
 * fallaron ni los cancelados: Stripe no dice si `amount_refunded` baja con ellos. Sin la lista, o si viene cortada, vale
 * `amount_refunded`.
 */
function devueltoDe(cargo: Objeto): number {
  const total = entero(cargo.amount_refunded);
  if (total === null) throw ilegible();
  const lista = esObjeto(cargo.refunds) ? cargo.refunds : null;
  if (!lista || !Array.isArray(lista.data) || lista.has_more !== false) return total;
  return lista.data.reduce((suma: number, r: unknown) => {
    const monto = esObjeto(r) ? entero(r.amount) : null;
    if (!esObjeto(r) || monto === null) throw ilegible();
    return r.status === "failed" || r.status === "canceled" ? suma : suma + monto;
  }, 0);
}

/**
 * PaymentIntent (con `latest_charge` expandido) -> PagoNormalizado. Lanza
 * proveedor_no_disponible si el objeto no se puede leer o si `latest_charge`
 * llega sin expandir: con el cargo sin leer no se sabe lo reembolsado ni el 3DS.
 * Tambien si la moneda no es mxn.
 */
export function normalizarPagoStripe(pi: unknown): PagoNormalizado {
  if (!esObjeto(pi)) throw ilegible();
  const estado = typeof pi.status === "string" ? ESTADOS_PAGO[pi.status] : undefined;
  const capturable = entero(pi.amount_capturable);
  const capturado = entero(pi.amount_received);
  if (estado === undefined || capturable === null || capturado === null) throw ilegible();
  // Pago al recibir solo cobra en pesos: otra moneda no es un pago de VICINO
  // que se pueda reconciliar en centavos de MXN.
  if (pi.currency !== "mxn") throw ilegible();

  const cargo = pi.latest_charge;
  let reembolsado = 0;
  let tresDS: string | null = null;
  let captureBefore: string | null = null;
  if (cargo !== null && cargo !== undefined) {
    if (!esObjeto(cargo)) throw ilegible();
    reembolsado = devueltoDe(cargo);
    const detalles = esObjeto(cargo.payment_method_details) ? cargo.payment_method_details : null;
    const tarjeta = detalles && esObjeto(detalles.card) ? detalles.card : null;
    if (tarjeta) {
      const tds = esObjeto(tarjeta.three_d_secure) ? tarjeta.three_d_secure : null;
      tresDS = tds && typeof tds.result === "string" ? tds.result : null;
      captureBefore = segundosAIso(tarjeta.capture_before);
    }
  }
  return {
    estado,
    capturable,
    capturado,
    reembolsado,
    tresDS,
    captureBefore,
    porVencimiento: pi.cancellation_reason === "automatic",
  };
}

const ESTADOS_CONTRACARGO: Readonly<Record<string, ContracargoNormalizado["estado"]>> = Object.freeze({
  warning_needs_response: "abierto",
  warning_under_review: "abierto",
  needs_response: "abierto",
  under_review: "abierto",
  // Fuera de la lista del contrato pero en los tipos de stripe@23.3.0: una
  // apelacion sigue abierta y un contracargo evitado no quita dinero.
  appeal_needs_response: "abierto",
  appeal_under_review: "abierto",
  won: "ganado",
  warning_closed: "ganado",
  prevented: "ganado",
  lost: "perdido",
});

/** Dispute -> ContracargoNormalizado. Un estado desconocido lanza (el evento queda pendiente). */
export function normalizarContracargoStripe(d: unknown): ContracargoNormalizado {
  if (!esObjeto(d)) throw ilegible();
  const contracargoId = id(d.id);
  const monto = entero(d.amount);
  const estado = typeof d.status === "string" ? ESTADOS_CONTRACARGO[d.status] : undefined;
  if (!contracargoId || monto === null || estado === undefined) throw ilegible();
  // `reason` es un valor cerrado de Stripe (fraudulent, product_not_received...), no texto de nadie.
  const motivo = typeof d.reason === "string" && /^[a-z_]{1,64}$/.test(d.reason) ? d.reason : "otro";
  const evidencia = esObjeto(d.evidence_details) ? d.evidence_details : null;
  return {
    id: contracargoId,
    monto,
    motivo,
    estado,
    fechaLimite: evidencia ? segundosAIso(evidencia.due_by) : null,
  };
}

/**
 * La lista de disputas de un pago -> sus contracargos, del mas viejo al mas nuevo (Stripe manda primero el mas nuevo).
 * Lanza si viene cortada (`has_more`), si no es una lista o si trae la disputa de otro pago: a medias no se compara.
 */
export function normalizarContracargosStripe(lista: unknown, pagoId: string): ContracargoNormalizado[] {
  if (!esObjeto(lista) || !Array.isArray(lista.data) || lista.has_more !== false) throw ilegible();
  return lista.data.map((d: unknown) => {
    if (!esObjeto(d) || id(d.payment_intent) !== pagoId) throw ilegible();
    return normalizarContracargoStripe(d);
  }).reverse();
}

/**
 * Account -> CuentaNormalizada: `charges_enabled` manda; si no, `disabled_reason` la restringe. Quien todavia no
 * termina su alta (`details_submitted`) esta pendiente aunque traiga un motivo: Stripe lo pone desde que crea la
 * cuenta, porque le faltan todos los datos. Un rechazo si la restringe: terminar el alta no lo quita.
 */
export function normalizarCuentaStripe(a: unknown): CuentaNormalizada {
  if (!esObjeto(a)) throw ilegible();
  if (a.charges_enabled === true) return { estado: "activa", puedeCobrar: true };
  const req = esObjeto(a.requirements) ? a.requirements : null;
  const motivo = typeof req?.disabled_reason === "string" ? req.disabled_reason : "";
  const altaSinTerminar = a.details_submitted === false && !motivo.startsWith("rejected.");
  return { estado: motivo === "" || altaSinTerminar ? "pendiente" : "restringida", puedeCobrar: false };
}
