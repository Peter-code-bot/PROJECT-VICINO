// pagos-reserva: crear la orden, apartar el monto y releer el pago (design sec. 3, pasos 4-5).
// `{accion: 'crear', saleId}` -> `{ordenId, estado, repetida}`
// `{accion: 'pagar', ordenId}` -> `{clientSecret, llavePublicable, cuentaConectada, monto}`
// `{accion: 'sincronizar', ordenId}` -> `{estado}`
// Crear y pagar se apagan con PAGOS_HABILITADO; sincronizar sigue, para que una
// orden ya pagada no se quede sin estado. Montos y cuenta salen siempre de la
// base, nunca del cuerpo.
import { ErrorPagos, errorInterno, manejador } from "../_shared/pagos/errores.ts";
import { campoUuid, leerCuerpo, respuestaOk } from "../_shared/pagos/http.ts";
import type { DepsBase, EstadoOrden, EventoNormalizado, IdProveedor } from "../_shared/pagos/tipos.ts";

interface OrdenCreada {
  orden_id: string;
  estado: EstadoOrden;
  repetida: boolean;
}

interface DatosReserva {
  operacion_id: string;
  monto: number;
  comision: number;
  cuenta_externa_id: string;
  pago_externo_id: string | null;
  estado_orden: EstadoOrden;
}

interface DatosOrden {
  estado: EstadoOrden;
  proveedor: IdProveedor;
  cuenta_externa_id: string;
  pago_externo_id: string | null;
  monto_autorizado: number;
}

interface Aplicado {
  aplicado: boolean;
  motivo: string | null;
  orden_id: string | null;
  estado: EstadoOrden | null;
  alerta: string | null;
}

export function crearManejadorReserva(deps: DepsBase): (req: Request) => Promise<Response> {
  return manejador(async (req) => {
    const cuerpo = await leerCuerpo(req);
    const accion = cuerpo.accion;
    if (accion !== "crear" && accion !== "pagar" && accion !== "sincronizar") {
      throw new ErrorPagos("solicitud_invalida", 400);
    }
    if (accion !== "sincronizar" && !deps.config.habilitado) throw new ErrorPagos("pagos_apagados", 503);
    const usuario = await deps.usuario(req);
    if (!usuario) throw new ErrorPagos("sesion_invalida", 401);

    if (accion === "crear") {
      const saleId = campoUuid(cuerpo, "saleId");
      // Con el JWT de quien llama: la base decide si es el comprador.
      const r = await usuario.rpc.llamar<OrdenCreada>("crear_orden_protegida", { p_sale_id: saleId });
      return respuestaOk({ ordenId: r.orden_id, estado: r.estado, repetida: r.repetida });
    }

    const ordenId = campoUuid(cuerpo, "ordenId");

    if (accion === "pagar") {
      const d = await deps.servicio.llamar<DatosReserva>("pagos_iniciar_reserva", {
        p_orden_id: ordenId,
        p_user_id: usuario.id,
      });
      // La clave es la operacion: un doble toque o un reintento devuelve el mismo
      // PaymentIntent. Si el proveedor falla (502/409) no se registra nada.
      const reserva = await deps.proveedor.crearReserva({
        ordenId,
        cuentaId: d.cuenta_externa_id,
        monto: d.monto,
        comision: d.comision,
        clave: d.operacion_id,
      });
      if (d.pago_externo_id && d.pago_externo_id !== reserva.pagoId) {
        // Un segundo PaymentIntent para la misma orden: no se entrega al cliente.
        deps.avisar("inconsistencia", { orden_id: ordenId, operacion_id: d.operacion_id });
        throw errorInterno();
      }
      await deps.servicio.llamar<null>("pagos_registrar_reserva", {
        p_operacion_id: d.operacion_id,
        p_pago_externo_id: reserva.pagoId,
      });
      return respuestaOk({
        clientSecret: reserva.clientSecret,
        llavePublicable: deps.config.stripePublicable,
        cuentaConectada: d.cuenta_externa_id,
        monto: d.monto,
      });
    }

    // sincronizar: relee el pago en el proveedor y lo aplica como cualquier evento.
    const d = await deps.servicio.llamar<DatosOrden>("pagos_datos_orden", {
      p_orden_id: ordenId,
      p_user_id: usuario.id,
    });
    if (!d.pago_externo_id) return respuestaOk({ estado: d.estado });
    if (d.proveedor !== deps.proveedor.id) throw errorInterno();
    const pago = await deps.proveedor.consultarPago({ pagoId: d.pago_externo_id, cuentaId: d.cuenta_externa_id });
    const evento: EventoNormalizado = {
      tipo: "pago.sincronizado",
      proveedor: d.proveedor,
      cuentaExternaId: d.cuenta_externa_id,
      pagoExternoId: d.pago_externo_id,
      pago,
      contracargo: null,
      cuenta: null,
    };
    const r = await deps.servicio.llamar<Aplicado>("aplicar_evento_pago", { p_evento: evento });
    if (r.alerta) deps.avisar(r.alerta, { orden_id: ordenId });
    return respuestaOk({ estado: r.estado ?? d.estado });
  });
}
