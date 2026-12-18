// Montos en centavos enteros (MXN). Modulo puro.
import { ErrorPagos } from "./tipos.ts";

/** Minimo y maximo por orden (Global Constraints): $10 y $1,500. */
export const MONTO_MINIMO = 1000;
export const MONTO_MAXIMO = 150000;

export function esCentavos(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
}

/**
 * Parametros de monto de un PaymentIntent. El monto sale siempre de la base
 * (pagos_iniciar_reserva); esto solo se niega a mandar algo que no tenga
 * sentido. Sin comision no se manda application_fee_amount.
 */
export function parametrosDeMonto(i: { monto: number; comision: number }): {
  amount: number;
  application_fee_amount?: number;
} {
  const { monto, comision } = i;
  if (!esCentavos(monto) || monto < MONTO_MINIMO || monto > MONTO_MAXIMO) {
    throw new ErrorPagos("monto_invalido", 422);
  }
  if (!esCentavos(comision) || comision >= monto) {
    throw new ErrorPagos("monto_invalido", 422);
  }
  return comision === 0 ? { amount: monto } : { amount: monto, application_fee_amount: comision };
}
