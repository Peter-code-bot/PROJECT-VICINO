// Maquina de estados de la orden ("Estados y transiciones" del contrato). La
// autoridad es pagos_transicion_valida en SQL; esta copia la compara la prueba
// del contrato (T-30) en los 81 pares. Modulo puro.
import type { EstadoOrden } from "./tipos.ts";

export const ESTADOS_ORDEN: readonly EstadoOrden[] = Object.freeze([
  "pendiente_pago",
  "autorizada",
  "captura_pendiente",
  "captura_fallida",
  "cobrada",
  "en_disputa",
  "cancelada",
  "expirada",
  "reembolsada",
] as const);

export const TRANSICIONES: Readonly<Record<EstadoOrden, readonly EstadoOrden[]>> = Object.freeze({
  pendiente_pago: Object.freeze(["autorizada", "expirada", "cancelada"] as const),
  autorizada: Object.freeze(["captura_pendiente", "cancelada", "en_disputa"] as const),
  captura_pendiente: Object.freeze(["cobrada", "captura_fallida"] as const),
  captura_fallida: Object.freeze(["captura_pendiente", "cancelada", "en_disputa"] as const),
  cobrada: Object.freeze(["en_disputa", "reembolsada"] as const),
  en_disputa: Object.freeze(["cobrada", "captura_pendiente", "cancelada", "reembolsada"] as const),
  cancelada: Object.freeze([] as const),
  expirada: Object.freeze([] as const),
  // El banco puede rechazar la devolucion dias despues: la orden vuelve a revision.
  reembolsada: Object.freeze(["en_disputa"] as const),
});

export const ESTADOS_VIVOS: readonly EstadoOrden[] = Object.freeze([
  "pendiente_pago",
  "autorizada",
  "captura_pendiente",
  "captura_fallida",
  "en_disputa",
] as const);

/** Aqui la orden ya no espera nada. `reembolsada` solo sale de aqui si el banco rechaza la devolucion. */
export const ESTADOS_TERMINALES: readonly EstadoOrden[] = Object.freeze([
  "cancelada",
  "expirada",
  "reembolsada",
] as const);

export function esEstadoOrden(e: unknown): e is EstadoOrden {
  return typeof e === "string" && (ESTADOS_ORDEN as readonly string[]).includes(e);
}

export function transicionValida(de: EstadoOrden, a: EstadoOrden): boolean {
  const destinos = TRANSICIONES[de];
  return destinos !== undefined && destinos.includes(a);
}
