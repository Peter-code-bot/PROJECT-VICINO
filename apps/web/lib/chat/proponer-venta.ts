import type { createSaleConfirmation } from "@/app/(marketplace)/chat/actions";
import { TOPE_ACCION_MS } from "@/lib/auth/con-tope";
import { pedirConTope } from "@/lib/net/pedir-con-tope";

/**
 * Propone una venta. Va por su ruta, igual que contestarla (responder-operacion.ts). Si se corta o se vence, lanza: no
 * se sabe si quedó, y mandarla otra vez con la misma clave no crea otra.
 */
export function proponerVenta(
  venta: Parameters<typeof createSaleConfirmation>[0],
): ReturnType<typeof createSaleConfirmation> {
  return pedirConTope("/api/chat/operaciones", venta, { metodo: "PUT", tope: TOPE_ACCION_MS });
}
