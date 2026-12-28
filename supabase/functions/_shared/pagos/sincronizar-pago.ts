// Relee el pago de una orden en el proveedor y lo aplica como cualquier evento, sin esperar su aviso. Lo usan
// pagos-reserva (`sincronizar`) y pagos-trabajador (antes de vencer una orden y en la comparacion de cada dia, que
// ademas relee las disputas). Modulo puro.
import { errorInterno } from "./errores.ts";
import type {
  Avisar,
  ClienteRpc,
  ContracargoNormalizado,
  EstadoOrden,
  EventoNormalizado,
  IdProveedor,
  PagoNormalizado,
  ProveedorPagos,
} from "./tipos.ts";

export interface PagoDeOrden {
  orden_id: string;
  proveedor: IdProveedor;
  cuenta_externa_id: string;
  pago_externo_id: string;
}

export interface DepsSincronizar {
  /** El cliente de servicio. */
  rpc: ClienteRpc;
  proveedor: ProveedorPagos;
  avisar: Avisar;
}

interface Aplicado {
  aplicado: boolean;
  motivo: string | null;
  orden_id: string | null;
  estado: EstadoOrden | null;
  alerta: string | null;
}

/** Sin eventoId: es una relectura, y lo que la base ya tiene anotado no vuelve a contar ni a avisar. */
async function aplicar(
  deps: DepsSincronizar,
  orden: PagoDeOrden,
  leido: Pick<EventoNormalizado, "tipo" | "pago" | "contracargo">,
): Promise<EstadoOrden | null> {
  const evento: EventoNormalizado = {
    ...leido,
    proveedor: orden.proveedor,
    cuentaExternaId: orden.cuenta_externa_id,
    pagoExternoId: orden.pago_externo_id,
    cuenta: null,
  };
  const r = await deps.rpc.llamar<Aplicado>("aplicar_evento_pago", { p_evento: evento });
  if (r.alerta) deps.avisar(r.alerta, { orden_id: orden.orden_id });
  return r.estado;
}

/**
 * El pago que se leyo y el estado en que queda la orden; null si la base no la encontro. Lanza si no se pudo leer o
 * aplicar.
 */
export async function sincronizarPago(
  deps: DepsSincronizar,
  orden: PagoDeOrden,
): Promise<{ estado: EstadoOrden | null; pago: PagoNormalizado }> {
  // Una orden de otro proveedor no se toca con este.
  if (orden.proveedor !== deps.proveedor.id) throw errorInterno();
  const pago = await deps.proveedor.consultarPago({ pagoId: orden.pago_externo_id, cuentaId: orden.cuenta_externa_id });
  return { estado: await aplicar(deps, orden, { tipo: "pago.sincronizado", pago, contracargo: null }), pago };
}

/** Las disputas del pago, que consultarPago no trae. Cada una se aplica como su aviso: abierta, o ya con resultado. */
export async function sincronizarContracargos(
  deps: DepsSincronizar,
  orden: PagoDeOrden,
): Promise<ContracargoNormalizado[]> {
  const contracargos = await deps.proveedor.listarContracargos({
    pagoId: orden.pago_externo_id,
    cuentaId: orden.cuenta_externa_id,
  });
  for (const contracargo of contracargos) {
    const tipo = contracargo.estado === "abierto" ? "contracargo.abierto" : "contracargo.cerrado";
    await aplicar(deps, orden, { tipo, pago: null, contracargo });
  }
  return contracargos;
}
