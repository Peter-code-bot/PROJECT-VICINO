/**
 * Un mensaje del chat mientras no se sabe que salio, y como reconocerlo si al
 * final si estaba guardado, para no mandarlo dos veces. Lo usa
 * app/(marketplace)/chat/[id]/chat-window.tsx; sin React, como sin-texto-del-fallo.ts.
 */
import { comparar, type Cursor } from "../realtime/reconciliar-chat";
import { leerAdjuntos } from "./attachments";
import { quitarEtiquetasHtml } from "./quitar-etiquetas";
import { AVISO_ENVIAR } from "./sin-texto-del-fallo";

/** Lo que contesta un envio cortado, o sin respuesta a tiempo. No se le ensena a nadie. */
export const SIN_CONFIRMAR = "No sabemos si tu mensaje salió.";

/** Lo que lleva un globo que todavia no es un mensaje guardado. */
export interface Envio {
  /** Ultimo mensaje confirmado al mandarlo: uno de antes no puede ser este. */
  desde: Cursor | null;
  inquiryProduct: string | null;
  replyMessageId: string | null;
  /** La misma en cada intento: con ella se guarda una sola vez. Falta en lo apuntado antes de que existiera. */
  clave?: string;
  /** null mientras sale. Sin motivo no se sabe si salio: se corto o no hubo respuesta. */
  fallo: { motivo: string | null } | null;
}

interface MensajeDelHilo {
  id: string;
  autor_id: string;
  texto: string;
  attachments: unknown;
  created_at: string | null;
  clave_idempotencia?: string | null;
  envio?: Envio;
}

/** Por que dijo que no el servidor, o null si el mensaje pudo salir. */
export function motivoDelRechazo(error: unknown): string | null {
  const mensaje = error instanceof Error ? error.message : "";
  return !mensaje || mensaje === SIN_CONFIRMAR || mensaje.startsWith(AVISO_ENVIAR) ? null : mensaje;
}

/** El id con el que quedo guardado, si la respuesta lo trae. */
export function idGuardado(resultado: unknown): string | null {
  const id = (resultado as { data?: { id?: unknown } } | null | undefined)?.data?.id;
  return typeof id === "string" ? id : null;
}

const rutas = (attachments: unknown) => leerAdjuntos(attachments).map((a) => a.path).join();


/** Si `guardado` es el mensaje que se mando con `globo`: por su clave o, si falta, por lo que dice. */
export function esElEnvio(guardado: MensajeDelHilo, globo: MensajeDelHilo): boolean {
  if (guardado.id.startsWith("temp-") || guardado.autor_id !== globo.autor_id || !guardado.created_at) return false;
  if (guardado.clave_idempotencia && globo.envio?.clave) return guardado.clave_idempotencia === globo.envio.clave;
  // El servidor guarda el texto sin lo que parece una etiqueta.
  if (guardado.texto !== quitarEtiquetasHtml(globo.texto)) return false;
  const desde = globo.envio?.desde;
  if (desde && comparar({ id: guardado.id, created_at: guardado.created_at }, desde) <= 0) return false;
  return rutas(guardado.attachments) === rutas(globo.attachments);
}

/**
 * Quita los globos que fallaron y cuyo mensaje acaba de llegar guardado. Solo
 * cuentan los que no se veian antes, y cada uno quita un globo: de dos iguales
 * que fallaron pudo salir uno.
 */
export function sinLosQueSiSalieron<T extends MensajeDelHilo>(antes: readonly T[], ahora: T[]): T[] {
  const yaSeVeian = new Set(antes.map((m) => m.id));
  const usados = new Set<string>();
  const salieron = new Set<string>();
  for (const globo of ahora.filter((m) => m.envio?.fallo)) {
    const guardado = ahora.find((m) => !yaSeVeian.has(m.id) && !usados.has(m.id) && esElEnvio(m, globo));
    if (!guardado) continue;
    usados.add(guardado.id);
    salieron.add(globo.id);
  }
  return salieron.size > 0 ? ahora.filter((m) => !salieron.has(m.id)) : ahora;
}
