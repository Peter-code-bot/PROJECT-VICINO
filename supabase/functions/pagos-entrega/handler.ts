// pagos-entrega: el vendedor teclea el codigo y se cobra en la misma peticion
// (design sec. 3, paso 7). `{ordenId, codigo}` -> `{estado}` con `cobrada`,
// `captura_pendiente`, `captura_fallida` o, con un contracargo ya abierto,
// `en_disputa`. Codigo incorrecto: 409 codigo_incorrecto con
// `{intentosRestantes, bloqueadoHasta, congelado}`. Cobros en pausa: 409
// cobro_suspendido, con `{pausaGeneral: true}` si es la de todos.
// Sigue con PAGOS_HABILITADO apagado: una orden ya apartada se tiene que poder cobrar.
// El codigo nunca se registra ni sale en una respuesta, log o alerta.
import { ejecutarOperacion } from "../_shared/pagos/ejecutar-operacion.ts";
import { ErrorPagos, manejador } from "../_shared/pagos/errores.ts";
import { campoUuid, leerCuerpo, respuestaOk } from "../_shared/pagos/http.ts";
import type { DepsBase } from "../_shared/pagos/tipos.ts";

/** Holgura para espacios y guiones; la base quita todo lo que no sea digito. */
const MAX_CODIGO = 32;

type Validacion =
  | { ok: true; operacion_id: string }
  | { ok: false; motivo: string; intentos_restantes: number; bloqueado_hasta: string | null; congelado: boolean };

/** La base dice que sus cobros estan en pausa, pero no si es la de todos: a quien vende se le explica distinto. */
async function conSuPausa(deps: DepsBase, vendedorId: string, error: unknown): Promise<never> {
  const pausados = error instanceof ErrorPagos && error.codigo === "cobro_suspendido";
  if (pausados && (await deps.enPausaGeneral(vendedorId).catch(() => false))) {
    throw new ErrorPagos(error.codigo, error.http, { pausaGeneral: true });
  }
  throw error;
}

export function crearManejadorEntrega(deps: DepsBase): (req: Request) => Promise<Response> {
  return manejador(async (req) => {
    const usuario = await deps.usuario(req);
    if (!usuario) throw new ErrorPagos("sesion_invalida", 401);
    const cuerpo = await leerCuerpo(req);
    const ordenId = campoUuid(cuerpo, "ordenId");
    const codigo = cuerpo.codigo;
    if (typeof codigo !== "string" || codigo.length === 0 || codigo.length > MAX_CODIGO) {
      throw new ErrorPagos("solicitud_invalida", 400);
    }

    // Con el JWT del vendedor: la base valida quien es, la cuenta y el codigo.
    const v = await usuario.rpc
      .llamar<Validacion>("validar_codigo_entrega", { p_orden_id: ordenId, p_codigo: codigo })
      .catch((error: unknown) => conSuPausa(deps, usuario.id, error));
    if (!v.ok) {
      throw new ErrorPagos("codigo_incorrecto", 409, {
        intentosRestantes: v.intentos_restantes,
        bloqueadoHasta: v.bloqueado_hasta,
        congelado: v.congelado,
      });
    }

    // El codigo ya quedo verificado: pase lo que pase con el proveedor, la orden
    // esta en captura_pendiente y el trabajador reintenta con la misma clave.
    try {
      const r = await ejecutarOperacion({ rpc: deps.servicio, proveedor: deps.proveedor, avisar: deps.avisar }, v.operacion_id);
      return respuestaOk({ estado: r.estado_orden });
    } catch {
      return respuestaOk({ estado: "captura_pendiente" });
    }
  });
}
