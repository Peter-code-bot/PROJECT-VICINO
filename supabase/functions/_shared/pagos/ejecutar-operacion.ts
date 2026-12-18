// Ejecuta una operacion de dinero (capturar, anular, reembolsar) contra el
// proveedor y registra el resultado en la base. Modulo puro: recibe el RPC de
// servicio y el proveedor. Reglas (design sec. 7, C5):
// - la clave de idempotencia es el id de la operacion, igual en cada intento;
// - un resultado `desconocido` deja la operacion pendiente y el siguiente
//   intento consulta el pago ANTES de volver a llamar (no se cobra dos veces);
// - una operacion con mas de 20 h tambien consulta primero: Stripe olvida las
//   claves a las 24 h.
import type {
  Avisar,
  ClienteRpc,
  DatosOperacion,
  EstadoOrden,
  PagoNormalizado,
  ProveedorPagos,
  ResultadoOperacion,
} from "./tipos.ts";
import { ErrorPagos } from "./tipos.ts";

const VEINTE_HORAS_MS = 20 * 60 * 60 * 1000;

export function debeConsultar(op: DatosOperacion, ahora: Date): boolean {
  if (op.intentos > 0) return true;
  const creada = Date.parse(op.creada_at);
  // Una fecha ilegible no se toma como reciente.
  if (Number.isNaN(creada)) return true;
  return ahora.getTime() - creada > VEINTE_HORAS_MS;
}

export type Paso =
  | { hacer: "llamar" }
  | { hacer: "registrar"; resultado: "ok" | "rechazo"; pago: PagoNormalizado };

/** Con el pago releido, decide si el efecto ya esta hecho, si ya no se puede o si hay que llamar. */
export function decidirPaso(op: DatosOperacion, pago: PagoNormalizado | null): Paso {
  // `reservar` no pasa por aqui (pagos-reserva la hace en la peticion del comprador).
  if (op.tipo === "reservar") throw new ErrorPagos("operacion_no_disponible", 404);
  if (pago === null) return { hacer: "llamar" };
  const registrar = (resultado: "ok" | "rechazo"): Paso => ({ hacer: "registrar", resultado, pago });
  switch (op.tipo) {
    case "capturar":
      if (pago.estado === "capturado") return registrar("ok");
      if (pago.estado === "requiere_captura") return { hacer: "llamar" };
      return registrar("rechazo");
    case "anular":
      if (pago.estado === "anulado") return registrar("ok");
      if (pago.estado === "requiere_captura" || pago.estado === "requiere_pago") return { hacer: "llamar" };
      return registrar("rechazo");
    case "reembolsar":
      if (pago.reembolsado >= op.monto_reembolsado + op.monto) return registrar("ok");
      if (pago.estado === "capturado") return { hacer: "llamar" };
      return registrar("rechazo");
    default:
      throw new ErrorPagos("operacion_no_disponible", 404);
  }
}

export interface ResultadoEjecucion {
  estado_orden: EstadoOrden;
  estado_operacion: "pendiente" | "ok" | "fallo";
  alerta: string | null;
}

export interface DepsEjecutar {
  rpc: ClienteRpc;
  proveedor: ProveedorPagos;
  avisar?: Avisar;
  ahora?: () => Date;
}

async function llamarProveedor(proveedor: ProveedorPagos, op: DatosOperacion, pagoId: string): Promise<ResultadoOperacion> {
  const base = { pagoId, cuentaId: op.cuenta_externa_id, clave: op.operacion_id };
  try {
    switch (op.tipo) {
      case "capturar":
        return await proveedor.capturar({ ...base, monto: op.monto });
      case "anular":
        return await proveedor.anular(base);
      case "reembolsar":
        return await proveedor.reembolsar({ ...base, monto: op.monto });
      default:
        throw new ErrorPagos("operacion_no_disponible", 404);
    }
  } catch (e) {
    if (e instanceof ErrorPagos && e.codigo === "operacion_no_disponible") throw e;
    // El adaptador no deberia lanzar aqui; si lo hace, no se sabe si hubo efecto.
    return { resultado: "desconocido", codigo: "proveedor_no_disponible" };
  }
}

export async function ejecutarOperacion(deps: DepsEjecutar, operacionId: string): Promise<ResultadoEjecucion> {
  const { rpc, proveedor } = deps;
  const ahora = deps.ahora ?? (() => new Date());
  const op = await rpc.llamar<DatosOperacion>("pagos_datos_operacion", { p_operacion_id: operacionId });

  const registrar = async (
    resultado: "ok" | "rechazo" | "desconocido",
    pago: PagoNormalizado | null,
    codigo: string | null,
  ): Promise<ResultadoEjecucion> => {
    const r = await rpc.llamar<ResultadoEjecucion>("registrar_resultado_operacion", {
      p_operacion_id: op.operacion_id,
      p_resultado: resultado,
      p_pago: pago,
      p_codigo: codigo,
    });
    if (r.alerta) deps.avisar?.(r.alerta, { orden_id: op.orden_id, operacion_id: op.operacion_id });
    return r;
  };

  if (op.tipo === "reservar") throw new ErrorPagos("operacion_no_disponible", 404);

  if (op.estado !== "pendiente") {
    // Ya resuelta (otra peticion o el trabajador): sin llamar al proveedor. Por
    // contrato, registrar sobre una operacion no pendiente no tiene efecto y
    // devuelve el estado de la orden.
    return await registrar("desconocido", null, "no_pendiente");
  }

  if (op.proveedor !== proveedor.id) {
    // Una orden de otro proveedor no se toca con este; queda para el admin.
    return await registrar("desconocido", null, "proveedor_distinto");
  }

  const pagoId = op.pago_externo_id;
  if (!pagoId) return await registrar("rechazo", null, "sin_pago_externo");

  let pago: PagoNormalizado | null = null;
  if (debeConsultar(op, ahora())) {
    try {
      pago = await proveedor.consultarPago({ pagoId, cuentaId: op.cuenta_externa_id });
    } catch {
      return await registrar("desconocido", null, "proveedor_no_disponible");
    }
  }

  const paso = decidirPaso(op, pago);
  if (paso.hacer === "registrar") {
    return await registrar(paso.resultado, paso.pago, paso.resultado === "rechazo" ? "estado_no_permite" : null);
  }

  const resultado = await llamarProveedor(proveedor, op, pagoId);
  if (resultado.resultado === "ok") return await registrar("ok", resultado.pago, null);
  if (resultado.resultado === "desconocido") return await registrar("desconocido", null, resultado.codigo);

  // Rechazo: antes de darlo por definitivo se relee el pago, por si el efecto
  // ya estaba hecho (p. ej. una captura previa cuyo resultado se perdio).
  try {
    const releido = await proveedor.consultarPago({ pagoId, cuentaId: op.cuenta_externa_id });
    const despues = decidirPaso(op, releido);
    if (despues.hacer === "registrar" && despues.resultado === "ok") return await registrar("ok", despues.pago, null);
  } catch {
    // Sin poder releer, manda el rechazo del proveedor.
  }
  return await registrar("rechazo", null, resultado.codigo);
}
