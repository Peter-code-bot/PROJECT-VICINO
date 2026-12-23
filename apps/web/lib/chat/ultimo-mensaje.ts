import { cortarTexto } from "@/lib/cortar-texto";
import { esAvisoDePago } from "@/lib/pagos/oferta";
import { comparar } from "@/lib/realtime/reconciliar-chat";
import type { Database } from "@/types/database.types";
import { leerAdjuntos } from "./attachments";
import { esAvisoDeVenta } from "./venta-vencida";

export type UltimoMensaje = Pick<
  Database["public"]["Tables"]["messages"]["Row"],
  "autor_id" | "texto" | "attachments" | "message_type" | "created_at"
>;

/** Mas de lo que cabe en un renglon en cualquier ancho: el resto no tiene por que viajar. */
const LARGO_MAXIMO = 120;

/**
 * Los mensajes que escribe la base, en corto: el suyo es largo y repite el
 * titulo de la publicacion, que la fila ya trae. Dicen lo que paso, no como va.
 * Las citas, los rechazos y las cancelaciones no estan: viajan como un mensaje
 * normal, con las palabras de quien agenda o cierra.
 */
const AVISOS: Readonly<Record<string, string>> = {
  purchase_intent: "Solicitud de compra",
  sale_proposed: "Propuesta de venta",
  sale_confirmed: "Venta confirmada",
  venta_por_vencer: "Falta confirmar la venta",
  venta_vencida: "Venta vencida",
  pago_apartado: "Pago apartado",
  pago_cobrado: "Pago cobrado",
  pago_cancelado_comprador: "Pago cancelado",
  pago_cancelado_vendedor: "Pago cancelado",
  pago_cancelado: "Pago cancelado",
  pago_vencido: "Se acabó el plazo de entrega",
  pago_reclamo: "Problema reportado con el pago",
  pago_reclamo_respondido: "El vendedor respondió al reclamo",
  pago_contracargo_abierto: "Pago en revisión",
  pago_en_revision: "Pago en revisión",
  pago_resuelto: "Terminó la revisión del pago",
  pago_contracargo: "Terminó la revisión del pago",
};

/**
 * El renglon del ultimo mensaje en la lista de chats, visto por `userId`. Null
 * si no hay nada que ensenar: sin mensajes, o el ultimo es de antes de que esta
 * persona borrara el chat (`borradoEn`), y entonces los demas tambien.
 */
export function vistaDelUltimoMensaje(
  mensaje: UltimoMensaje | undefined,
  userId: string,
  borradoEn: string | null,
): string | null {
  if (!mensaje || (borradoEn && !esPosterior(mensaje.created_at, borradoEn))) return null;

  const { message_type: tipo } = mensaje;
  const texto = mensaje.texto.replace(/\s+/g, " ").trim();
  const contenido = AVISOS[tipo] ?? (texto || (leerAdjuntos(mensaje.attachments).length > 0 ? "Foto" : ""));
  if (!contenido) return null;

  // La base firma con una de las dos personas la venta cerrada, los pagos y los avisos de una venta por confirmar, pero
  // nadie los escribio.
  const conAutor = tipo !== "sale_confirmed" && !esAvisoDePago(tipo) && !esAvisoDeVenta(tipo);
  return cortarTexto(conAutor && mensaje.autor_id === userId ? `Tú: ${contenido}` : contenido, LARGO_MAXIMO);
}

/** El mismo corte que dentro del chat (created_at > borrado), con los microsegundos de la base. */
function esPosterior(creado: string | null, borradoEn: string): boolean {
  return creado !== null && comparar({ created_at: creado, id: "" }, { created_at: borradoEn, id: "" }) > 0;
}
