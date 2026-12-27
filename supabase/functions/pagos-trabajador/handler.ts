// pagos-trabajador: lo llama pg_cron cada minuto (design sec. 8). En este orden:
// eventos pendientes del buzon, relectura de los pagos por vencer, vencer_ordenes,
// operaciones pendientes, purga y latido; y al final, unas cuantas de la comparacion
// de cada dia. Con `Authorization: Bearer <PAGOS_TRABAJADOR_SECRET>` (verify_jwt =
// false). Deja de tomar trabajo nuevo al pasar el presupuesto; lo que tomo y no
// alcanzo vuelve solo al vencer el arriendo de 2 min. Sigue con PAGOS_HABILITADO
// apagado.
import { compararPagos } from "../_shared/pagos/comparar-pagos.ts";
import { soloIdsInternos } from "../_shared/pagos/contrato.ts";
import { ejecutarOperacion } from "../_shared/pagos/ejecutar-operacion.ts";
import { ErrorPagos, manejador } from "../_shared/pagos/errores.ts";
import { bearer, igualEnTiempoConstante, respuestaOk } from "../_shared/pagos/http.ts";
import { procesarEvento } from "../_shared/pagos/procesar-evento.ts";
import { type PagoDeOrden, sincronizarPago } from "../_shared/pagos/sincronizar-pago.ts";
import type { DepsBase, EventoPendiente, TipoOperacion } from "../_shared/pagos/tipos.ts";

export const LIMITE_LOTE = 20;
/** Todo lo que da pagos_por_vencer. Cada pasada vence hasta 20, las de plazo mas viejo, pero esa lista empieza por las
 * de plazo mas nuevo: con un tope menor se quedan fuera justo las que vencen. */
export const LIMITE_POR_VENCER = 100;

export interface DepsTrabajador extends DepsBase {
  ahora: () => number;
  presupuestoMs: number;
  /** El de la comparacion de cada dia, aparte: no le quita tiempo a lo demas. */
  presupuestoCompararMs: number;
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

    // 2. Antes de vencer, se pregunta como va el pago de las que ya tienen uno: el banco pudo apartar el monto y el
    // aviso perderse. De la de plazo mas viejo a la mas nueva: asi el presupuesto se gasta primero en las que vencen
    // en esta pasada. Las que ya fallaron al vencer tambien quedan al frente, porque la lista no las distingue
    // (design sec. 8). Si la lista falla, lo demas sigue; el error sale al final.
    let fallo: unknown = null;
    let porVencer: PagoDeOrden[] = [];
    if (queda()) {
      try {
        const lista = await rpc.llamar<PagoDeOrden[] | null>("pagos_por_vencer", { p_limite: LIMITE_POR_VENCER });
        porVencer = [...(lista ?? [])].reverse();
      } catch (e) {
        fallo = e;
      }
    }
    for (const orden of porVencer) {
      if (!queda()) break;
      try {
        await sincronizarPago(base, orden);
      } catch {
        // No se pudo preguntar: lo intenta la siguiente pasada. Si vence antes, anular suelta el monto.
      }
    }

    // 3. Vencimientos: siempre, son pocas filas y cancelan ordenes sin entrega. Si fallan, las operaciones y la
    // purga siguen; el error sale al final.
    let vencidas = 0;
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

    // 4. Operaciones pendientes, solo si queda presupuesto.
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

    // 5. Purga y latido: el latido solo se escribe si toda la pasada salio bien.
    await rpc.llamar<number>("pagos_purgar_eventos");
    if (fallo !== null) throw fallo;
    const resumen = { eventos, operaciones, vencidas };
    await rpc.llamar<null>("pagos_registrar_latido", { p_detalle: resumen });

    // 6. La comparacion de cada dia: con lo de arriba ya hecho y anotado. Nunca lanza.
    const inicioComparar = deps.ahora();
    const comparadas = await compararPagos(base, () => deps.ahora() - inicioComparar < deps.presupuestoCompararMs);
    return respuestaOk({ ...resumen, comparadas });
  });
}
