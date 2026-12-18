// pagos-cancelar: comprador o vendedor cancelan antes de la entrega.
// `{ordenId, motivo?}` -> `{estado: 'cancelada'}`. Si hay pago apartado, la base
// crea la operacion `anular` y aqui se intenta en la misma peticion; si el
// proveedor no responde, la reintenta el trabajador. Sigue con PAGOS_HABILITADO
// apagado: una orden viva se tiene que poder cancelar.
import { ejecutarOperacion } from "../_shared/pagos/ejecutar-operacion.ts";
import { ErrorPagos, manejador } from "../_shared/pagos/errores.ts";
import { campoUuid, leerCuerpo, respuestaOk } from "../_shared/pagos/http.ts";
import type { DepsBase } from "../_shared/pagos/tipos.ts";

/** La base valida el valor (`motivo_invalido`); aqui solo la forma. */
const MAX_MOTIVO = 32;

export function crearManejadorCancelar(deps: DepsBase): (req: Request) => Promise<Response> {
  return manejador(async (req) => {
    const usuario = await deps.usuario(req);
    if (!usuario) throw new ErrorPagos("sesion_invalida", 401);
    const cuerpo = await leerCuerpo(req);
    const ordenId = campoUuid(cuerpo, "ordenId");
    const motivo = cuerpo.motivo ?? null;
    if (motivo !== null && (typeof motivo !== "string" || motivo.length > MAX_MOTIVO)) {
      throw new ErrorPagos("solicitud_invalida", 400);
    }

    const r = await usuario.rpc.llamar<{ estado: "cancelada"; operacion_id: string | null }>("cancelar_orden", {
      p_orden_id: ordenId,
      p_motivo: motivo,
    });
    if (r.operacion_id) {
      try {
        await ejecutarOperacion({ rpc: deps.servicio, proveedor: deps.proveedor, avisar: deps.avisar }, r.operacion_id);
      } catch {
        // La orden ya esta cancelada en la base; la anulacion queda para el trabajador.
      }
    }
    return respuestaOk({ estado: "cancelada" });
  });
}
