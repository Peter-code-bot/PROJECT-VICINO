import type { EstadoOrden, OrdenPagoVista, ReclamoVista } from "./tipos";

/**
 * Que botones ve cada parte en la tarjeta de una orden. Es solo lo que la
 * pantalla ofrece: cada RPC y cada Edge Function vuelve a comprobar estado,
 * parte y plazos, y una accion que ya no aplica responde con su hint.
 */

export type AccionPago = "pagar" | "cancelar" | "revelar_codigo" | "teclear_codigo" | "abrir_reclamo" | "responder_reclamo";

export function accionesDeOrden(i: {
  orden: OrdenPagoVista;
  rol: "comprador" | "vendedor";
  reclamo: ReclamoVista | null;
  ahora: Date;
}): AccionPago[] {
  const { orden, rol, reclamo, ahora } = i;
  const reclamoAbierto = reclamo?.estado === "abierto";
  const antesDe = (limite: string | null) => limite !== null && ahora.getTime() < Date.parse(limite);
  const acciones: AccionPago[] = [];

  if (rol === "comprador") {
    switch (orden.estado) {
      case "pendiente_pago":
        acciones.push("pagar", "cancelar");
        break;
      case "autorizada":
        acciones.push("revelar_codigo", "cancelar", "abrir_reclamo");
        break;
      case "captura_fallida":
        acciones.push("abrir_reclamo");
        break;
      case "cobrada":
        if (antesDe(orden.reclamo_hasta)) acciones.push("abrir_reclamo");
        break;
      default:
        break;
    }
    // Un reclamo abierto por orden (indice unico): nunca se ofrece otro.
    return reclamoAbierto ? acciones.filter((accion) => accion !== "abrir_reclamo") : acciones;
  }

  switch (orden.estado) {
    case "pendiente_pago":
      acciones.push("cancelar");
      break;
    case "autorizada":
      acciones.push("teclear_codigo", "cancelar");
      break;
    case "en_disputa":
      if (reclamoAbierto && reclamo.respuesta === null && antesDe(reclamo.responder_hasta)) acciones.push("responder_reclamo");
      break;
    default:
      break;
  }
  return acciones;
}

/**
 * Mientras se cobra, la base no recibe reclamos. Dura poco y despues, se cobre o no, los vuelve a recibir: lo que ya
 * se estaba escribiendo espera ahi mismo.
 */
export function reclamoEnPausa(i: {
  orden: OrdenPagoVista;
  rol: "comprador" | "vendedor";
  reclamo: ReclamoVista | null;
}): boolean {
  return i.rol === "comprador" && i.orden.estado === "captura_pendiente" && i.reclamo?.estado !== "abierto";
}

const ETIQUETAS: Readonly<Record<EstadoOrden, string>> = {
  pendiente_pago: "Falta pagar",
  autorizada: "Monto apartado",
  captura_pendiente: "Cobrando…",
  captura_fallida: "No se pudo cobrar",
  cobrada: "Cobrado",
  en_disputa: "En revisión",
  cancelada: "Cancelado",
  expirada: "Vencido",
  reembolsada: "Reembolsado",
};

export function etiquetaDeEstado(e: EstadoOrden): string {
  return ETIQUETAS[e];
}

/**
 * La pantalla de pago de una orden. Se arma aqui y no con una plantilla en el
 * href para que el id vaya codificado en un solo sitio.
 */
export function rutaDePago(ordenId: string): string {
  return `/pagar/${encodeURIComponent(ordenId)}`;
}

/**
 * Entrada publica de Stripe a la cuenta de quien vende (docs.stripe.com/connect/express-dashboard, «Direct access»).
 * Pide un navegador: en la app lo abre el sistema, porque ese host no esta en allowNavigation.
 */
export const PANEL_DE_STRIPE = "https://connect.stripe.com/express_login";
