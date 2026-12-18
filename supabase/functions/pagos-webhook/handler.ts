// pagos-webhook: eventos de Stripe Connect (design sec. 8). Cuerpo crudo ->
// firma -> livemode contra PAGOS_MODO -> buzon con solo campos minimos -> 200 ->
// proceso al fondo (relee el objeto en el proveedor). Sin JWT de Supabase
// (verify_jwt = false): se autentica con la firma. Sigue con PAGOS_HABILITADO
// apagado: un pago en curso tiene que poder cerrarse.
import { ErrorPagos, manejador } from "../_shared/pagos/errores.ts";
import { resumirEventoStripe } from "../_shared/pagos/eventos.ts";
import { leerTexto, respuestaOk } from "../_shared/pagos/http.ts";
import { procesarEvento } from "../_shared/pagos/procesar-evento.ts";
import type { DepsBase, EventoPendiente } from "../_shared/pagos/tipos.ts";

/** Un evento de Stripe cabe de sobra; mas que esto no se lee. */
export const MAX_CUERPO_WEBHOOK = 256 * 1024;

export function crearManejadorWebhook(deps: DepsBase): (req: Request) => Promise<Response> {
  return manejador(async (req) => {
    const cuerpo = await leerTexto(req, MAX_CUERPO_WEBHOOK);
    const crudo = await deps.proveedor.verificarWebhook(cuerpo, req.headers.get("stripe-signature"));

    // livemode se compara antes de mirar el tipo: un evento de otro modo nunca se acepta.
    const livemode = (crudo !== null && typeof crudo === "object" ? (crudo as { livemode?: unknown }).livemode : undefined);
    if (typeof livemode === "boolean" && livemode !== (deps.config.modo === "produccion")) {
      throw new ErrorPagos("modo_no_coincide", 400);
    }

    const resumen = resumirEventoStripe(crudo);
    if (!resumen) return respuestaOk({}); // tipo que no interesa: 200 sin registrar

    const id = await deps.servicio.llamar<string | null>("pagos_registrar_evento", {
      p_proveedor: deps.proveedor.id,
      p_evento_externo_id: resumen.eventoExternoId,
      p_tipo: resumen.tipo,
      p_cuenta_externa_id: resumen.cuentaExternaId,
      p_objeto_id: resumen.objetoId,
      p_contracargo_id: resumen.contracargoId,
      p_livemode: resumen.livemode,
    });
    if (id === null) return respuestaOk({}); // repetido: ya esta en el buzon

    const pendiente: EventoPendiente = {
      id,
      proveedor: deps.proveedor.id,
      tipo: resumen.tipo,
      cuenta_externa_id: resumen.cuentaExternaId,
      objeto_id: resumen.objetoId,
      contracargo_id: resumen.contracargoId,
    };
    // Si el proceso falla o la funcion se apaga antes, el trabajador lo toma del buzon.
    deps.esperarAlFondo(procesarEvento({ rpc: deps.servicio, proveedor: deps.proveedor, avisar: deps.avisar }, pendiente));
    return respuestaOk({});
  });
}
