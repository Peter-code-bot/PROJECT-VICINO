// pagos-trabajador: lo llama pg_cron cada minuto (design sec. 8). En este orden:
// eventos pendientes del buzon, vencer_ordenes, operaciones pendientes, purga y
// latido. Con `Authorization: Bearer <PAGOS_TRABAJADOR_SECRET>` (verify_jwt =
// false). Deja de tomar trabajo nuevo al pasar el presupuesto; lo que tomo y no
// alcanzo vuelve solo al vencer el arriendo de 2 min. Sigue con PAGOS_HABILITADO apagado.
import { soloIdsInternos } from "../_shared/pagos/contrato.ts";
import { ejecutarOperacion } from "../_shared/pagos/ejecutar-operacion.ts";
import { ErrorPagos, manejador } from "../_shared/pagos/errores.ts";
import { bearer, igualEnTiempoConstante, respuestaOk } from "../_shared/pagos/http.ts";
import { procesarEvento } from "../_shared/pagos/procesar-evento.ts";
import type { DepsBase, EventoPendiente, TipoOperacion } from "../_shared/pagos/tipos.ts";

export const LIMITE_LOTE = 20;

export interface DepsTrabajador extends DepsBase {
  ahora: () => number;
  presupuestoMs: number;
}

interface Vencidas {
  expiradas: number;
  canceladas: number;
  alertas: unknown;
}

function contar(n: unknown): number {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : 0;
}

export function crearManejadorTrabajador(deps: DepsTrabajador): (req: Request) => Promise<Response> {
  return manejador(async (req) => {
    const secreto = deps.config.trabajadorSecreto;
    const dado = bearer(req);
    if (!secreto || !dado || !igualEnTiempoConstante(dado, secreto)) throw new ErrorPagos("sesion_invalida", 401);

    const inicio = deps.ahora();
    const queda = () => deps.ahora() - inicio < deps.presupuestoMs;
    const rpc = deps.servicio;
    const base = { rpc, proveedor: deps.proveedor, avisar: deps.avisar };

    // 1. Eventos del buzon (procesarEvento nunca lanza: marca o deja el arriendo).
    let eventos = 0;
    const pendientes = await rpc.llamar<EventoPendiente[] | null>("pagos_tomar_eventos", { p_limite: LIMITE_LOTE });
    for (const ev of pendientes ?? []) {
      if (!queda()) break;
      await procesarEvento(base, ev);
      eventos++;
    }

    // 2. Vencimientos: siempre, son pocas filas y cancelan ordenes sin entrega. Si fallan, las operaciones y la
    // purga siguen; el error sale al final.
    let vencidas = 0;
    let fallo: unknown = null;
    try {
      const v = await rpc.llamar<Vencidas | null>("vencer_ordenes");
      vencidas = contar(v?.expiradas) + contar(v?.canceladas);
      if (Array.isArray(v?.alertas)) {
        for (const a of v.alertas) {
          if (a && typeof a === "object" && typeof (a as { alerta?: unknown }).alerta === "string") {
            deps.avisar((a as { alerta: string }).alerta, soloIdsInternos(a as Record<string, string>));
          }
        }
      }
    } catch (e) {
      fallo = e;
    }

    // 3. Operaciones pendientes, solo si queda presupuesto.
    let operaciones = 0;
    if (queda()) {
      const ops = await rpc.llamar<Array<{ operacion_id: string; tipo: TipoOperacion }> | null>("pagos_tomar_operaciones", {
        p_limite: LIMITE_LOTE,
      });
      for (const op of ops ?? []) {
        if (!queda()) break;
        try {
          await ejecutarOperacion(base, op.operacion_id);
        } catch {
          // Queda pendiente; la toma la siguiente pasada.
        }
        operaciones++;
      }
    }

    // 4. Purga y latido: el latido solo se escribe si toda la pasada salio bien.
    await rpc.llamar<number>("pagos_purgar_eventos");
    if (fallo !== null) throw fallo;
    const resumen = { eventos, operaciones, vencidas };
    await rpc.llamar<null>("pagos_registrar_latido", { p_detalle: resumen });
    return respuestaOk(resumen);
  });
}
