// Relee el pago de una orden en el proveedor y lo aplica como cualquier evento, sin esperar su aviso. Lo usan
// pagos-reserva (`sincronizar`) y pagos-trabajador (antes de vencer una orden). Modulo puro.
import { errorInterno } from "./errores.ts";
import type { Avisar, ClienteRpc, EstadoOrden, EventoNormalizado, IdProveedor, ProveedorPagos } from "./tipos.ts";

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

/** El estado en que queda la orden; null si la base no la encontro. Lanza si no se pudo leer o aplicar. */
export async function sincronizarPago(deps: DepsSincronizar, orden: PagoDeOrden): Promise<EstadoOrden | null> {
  // Una orden de otro proveedor no se toca con este.
  if (orden.proveedor !== deps.proveedor.id) throw errorInterno();
  const pago = await deps.proveedor.consultarPago({ pagoId: orden.pago_externo_id, cuentaId: orden.cuenta_externa_id });
  const evento: EventoNormalizado = {
    tipo: "pago.sincronizado",
    proveedor: orden.proveedor,
    cuentaExternaId: orden.cuenta_externa_id,
    pagoExternoId: orden.pago_externo_id,
    pago,
    contracargo: null,
    cuenta: null,
  };
  const r = await deps.rpc.llamar<Aplicado>("aplicar_evento_pago", { p_evento: evento });
  if (r.alerta) deps.avisar(r.alerta, { orden_id: orden.orden_id });
  return r.estado;
}
