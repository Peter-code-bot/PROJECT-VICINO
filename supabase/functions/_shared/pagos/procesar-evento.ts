// Procesa un evento del buzon (pagos_eventos): relee el objeto en el proveedor,
// arma el EventoNormalizado y lo aplica con aplicar_evento_pago. El estado
// releido manda sobre el tipo del evento (design sec. 6): nunca se usa el
// objeto que trajo el webhook. Modulo puro.
import type {
  Avisar,
  ClienteRpc,
  ContracargoNormalizado,
  CuentaNormalizada,
  EventoNormalizado,
  EventoPendiente,
  PagoNormalizado,
  ProveedorPagos,
} from "./tipos.ts";
import { ErrorPagos } from "./tipos.ts";

interface ResultadoAplicar {
  aplicado: boolean;
  motivo: string | null;
  orden_id: string | null;
  estado: string | null;
  alerta: string | null;
}

/** Motivos que dejan el evento pendiente para el trabajador (p. ej. llego antes que la orden). */
const MOTIVOS_PENDIENTES = new Set(["orden_no_encontrada", "cuenta_no_encontrada"]);

export interface DepsProcesar {
  rpc: ClienteRpc;
  proveedor: ProveedorPagos;
  avisar?: Avisar;
}

async function marcar(rpc: ClienteRpc, id: string, procesado: boolean, error: string | null): Promise<void> {
  await rpc.llamar("pagos_marcar_evento", { p_evento_id: id, p_procesado: procesado, p_error: error });
}

async function releer(proveedor: ProveedorPagos, ev: EventoPendiente): Promise<EventoNormalizado> {
  let pago: PagoNormalizado | null = null;
  let contracargo: ContracargoNormalizado | null = null;
  let cuenta: CuentaNormalizada | null = null;
  let pagoExternoId: string | null = null;
  switch (ev.tipo) {
    case "contracargo.abierto":
    case "contracargo.cerrado":
      if (!ev.contracargo_id) throw new ErrorPagos("evento_invalido", 422);
      pagoExternoId = ev.objeto_id;
      contracargo = await proveedor.consultarContracargo({ contracargoId: ev.contracargo_id, cuentaId: ev.cuenta_externa_id });
      break;
    case "cuenta.actualizada":
      cuenta = await proveedor.estadoCuenta(ev.cuenta_externa_id);
      break;
    default:
      pagoExternoId = ev.objeto_id;
      pago = await proveedor.consultarPago({ pagoId: ev.objeto_id, cuentaId: ev.cuenta_externa_id });
  }
  return { eventoId: ev.id, tipo: ev.tipo, proveedor: ev.proveedor, cuentaExternaId: ev.cuenta_externa_id, pagoExternoId, pago,
    contracargo, cuenta };
}

function hintDe(e: unknown, porDefecto: string): string {
  return e instanceof ErrorPagos ? e.codigo : porDefecto;
}

export async function procesarEvento(deps: DepsProcesar, ev: EventoPendiente): Promise<"procesado" | "pendiente"> {
  const { rpc, proveedor } = deps;
  try {
    if (ev.proveedor !== proveedor.id) {
      await marcar(rpc, ev.id, false, "proveedor_distinto");
      return "pendiente";
    }

    let normalizado: EventoNormalizado;
    try {
      normalizado = await releer(proveedor, ev);
    } catch (e) {
      const hint = e instanceof ErrorPagos && e.codigo === "evento_invalido" ? "evento_invalido" : "proveedor_no_disponible";
      await marcar(rpc, ev.id, false, hint);
      return "pendiente";
    }

    let r: ResultadoAplicar;
    try {
      r = await rpc.llamar<ResultadoAplicar>("aplicar_evento_pago", { p_evento: normalizado });
    } catch (e) {
      await marcar(rpc, ev.id, false, hintDe(e, "error_interno"));
      return "pendiente";
    }
    if (r.alerta) {
      const ids: Record<string, string> = { evento_id: ev.id };
      if (r.orden_id) ids.orden_id = r.orden_id;
      deps.avisar?.(r.alerta, ids);
    }
    if (!r.aplicado && r.motivo !== null && MOTIVOS_PENDIENTES.has(r.motivo)) {
      await marcar(rpc, ev.id, false, r.motivo);
      return "pendiente";
    }
    // aplicado, repetido, anulada_tarde o sin nada que hacer: el evento ya cumplio.
    await marcar(rpc, ev.id, true, null);
    return "procesado";
  } catch {
    // Ni siquiera se pudo marcar: el arriendo de 2 min lo devuelve al trabajador.
    return "pendiente";
  }
}
