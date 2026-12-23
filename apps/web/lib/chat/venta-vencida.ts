import type { ChatOperation } from "./operations";

/** Con lo que se abre el formulario al volver a pedir una venta que venció. */
export interface VentaAnterior {
  id: string;
  total: number | null;
  cantidad: number;
  notas: string | null;
}

/** Los mensajes que escribe la base sobre una venta por confirmar: `venta_por_vencer` y `venta_vencida`. */
export function esAvisoDeVenta(tipo: string): boolean {
  return tipo.startsWith("venta_");
}

/**
 * Una venta vencida se puede volver a pedir, salvo que su publicación ya no se vea, que el chat tenga otra venta por
 * confirmar (la base admite una a la vez) o que de esa publicación ya haya algo posterior.
 */
export function sePuedeVolverAPedir(op: ChatOperation, todas: readonly ChatOperation[]): op is ChatOperation & { productId: string } {
  if (op.status !== "expired" || !op.productId || !op.product) return false;
  return !todas.some((otra) => otra.id !== op.id && (
    otra.status === "accepted" || otra.status === "pending_confirmation"
    || (otra.productId === op.productId && Date.parse(otra.createdAt) > Date.parse(op.createdAt))
  ));
}
