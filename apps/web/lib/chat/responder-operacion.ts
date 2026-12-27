import { TOPE_ACCION_MS } from "@/lib/auth/con-tope";
import { pedirConTope } from "@/lib/net/pedir-con-tope";
import type { ChatOperation, OperationAction, OperationProposal } from "./operations";

/** Lo que recibe app/api/chat/operaciones. `solicitud`: el mensaje con el que se pidió la compra. */
export interface RespuestaAOperacion {
  accion: OperationAction;
  solicitud: string | null;
  venta: string | null;
  propuesta?: OperationProposal;
}

/**
 * Manda lo que se tocó en una venta. Va por su ruta, igual que leerlas: una acción colgada por la señal detendría los
 * mensajes que se mandan después. Si se corta o se vence, lanza: no se sabe si quedó guardado, y repetirlo no lo duplica.
 */
export function responderOperacion(
  op: ChatOperation,
  accion: OperationAction,
  propuesta?: OperationProposal,
): Promise<{ success?: boolean; error?: string; code?: string }> {
  const respuesta: RespuestaAOperacion = { accion, solicitud: op.intentMessageId, venta: op.saleId, propuesta };
  return pedirConTope("/api/chat/operaciones", respuesta, { metodo: "PATCH", tope: TOPE_ACCION_MS });
}
