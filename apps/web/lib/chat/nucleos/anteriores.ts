import { traducirError } from "@/lib/errores/traducir";
import { reportarError } from "@/lib/observability/reportar";
import type { ContextoChat } from "../contexto";

/** Isomorfo: por eso reportarError y no Sentry directo. */
const reportar = (error: unknown) => reportarError(error, { tags: { action: "mensajesAnteriores" } });

/** Las 12 columnas de `messages` que devuelve "cargar anteriores". */
export interface MensajeDelChat {
  id: string;
  chat_id: string;
  autor_id: string;
  texto: string;
  attachments: unknown;
  // Los tres nullables salen del esquema real de `messages`: created_at y
  // los dos leido_por_* tienen DEFAULT, no NOT NULL. En la practica nunca
  // llegan vacios, pero el tipo no puede prometer lo que la base no obliga.
  created_at: string | null;
  leido_por_comprador: boolean | null;
  leido_por_vendedor: boolean | null;
  message_type?: string | null;
  intent_status?: string | null;
  publicacion_id?: string | null;
  sale_confirmation_id?: string | null;
}

export type ResultadoAnteriores = { items: MensajeDelChat[]; nextCursor: string | null; error?: string };

/** Lo que se lee cuando fallan y se pueden volver a pedir. */
export const SIN_LOS_ANTERIORES = "No se pudieron cargar los mensajes anteriores. Intenta de nuevo.";

/**
 * A5.1: cursor-based load-older for chat history, con el cliente de la cuenta
 * de `ctx`. En el servidor lo llama getMessagesBefore
 * (app/(marketplace)/chat/actions.ts) con la cookie; en el navegador servira
 * para el chat de otra cuenta. Isomorfo: ver contexto.ts.
 *
 * Returns messages strictly OLDER than `cursor` (ISO timestamp of the
 * currently-oldest message in view), ordered ASC for prepend at the
 * top of the existing list. `nextCursor` is the created_at of the
 * OLDEST returned item if the page was full; null otherwise (signals
 * "no more pages" to use-infinite-cursor.hasMore).
 *
 * RLS enforced: the initial 50 of lib/chat/cargar-chat.ts use the same
 * chats/messages policies. If a user is not a participant of `chatId`, the
 * SELECT returns 0 rows.
 */
export async function mensajesAnteriores(
  ctx: ContextoChat,
  entrada: { chatId: string; cursor: string; limit?: number },
): Promise<ResultadoAnteriores> {
  const { supabase, userId } = ctx;
  const { chatId, cursor, limit = 30 } = entrada;

  // CODEX M4 fix: validate the cursor BEFORE issuing the query. The
  // cursor is a client-supplied string; if it is not a valid ISO
  // timestamp, Supabase/Postgres rejects the cast with a verbose
  // message ("invalid input syntax for type timestamp with time zone")
  // that would leak DB internals to the client. Return a generic
  // error instead and never touch the DB on a malformed cursor.
  if (Number.isNaN(Date.parse(cursor))) {
    return { items: [], nextCursor: null, error: "Cursor invalido" };
  }

  // CODEX H2 fix: clamp the limit so a hostile direct caller cannot
  // request a huge page. 50 is generous for the chat load-older case
  // (the default is 30) without exposing the table to a 10k-row scan.
  const safeLimit = Math.min(Math.max(1, limit), 50);

  // Fetch DESC by created_at + .lt(cursor) to get the immediately-older
  // page. Reverse to ASC for the call-site to prepend without
  // additional sort. nextCursor = the oldest (now first) item's
  // created_at if the page filled; null otherwise.
  // Fetch the chat to check soft-delete timestamps for the current user
  const { data: chat, error: errorChat } = await supabase
    .from("chats")
    .select("comprador_id, vendedor_id, deleted_at_comprador, deleted_at_vendedor")
    .eq("id", chatId)
    .single();

  // PGRST116: no existe o no es suyo.
  if (errorChat && errorChat.code !== "PGRST116") {
    return { items: [], nextCursor: null, error: traducirError(errorChat, SIN_LOS_ANTERIORES, reportar) };
  }
  if (!chat) return { items: [], nextCursor: null, error: "Chat no encontrado" };
  if (userId !== chat.comprador_id && userId !== chat.vendedor_id) {
    return { items: [], nextCursor: null, error: "No autorizado" };
  }

  const isBuyer = userId === chat.comprador_id;
  const deletedAt = isBuyer ? chat.deleted_at_comprador : chat.deleted_at_vendedor;

  const mensajesPrevios = supabase
    .from("messages")
    .select(
      "id, chat_id, autor_id, texto, attachments, created_at, leido_por_comprador, leido_por_vendedor, message_type, intent_status, publicacion_id, sale_confirmation_id",
    )
    .eq("chat_id", chatId)
    .lt("created_at", cursor)
    .order("created_at", { ascending: false })
    .limit(safeLimit);
  const messagesQuery = deletedAt ? mensajesPrevios.gt("created_at", deletedAt) : mensajesPrevios;

  const { data, error } = await messagesQuery;

  if (error) {
    return { items: [], nextCursor: null, error: traducirError(error, SIN_LOS_ANTERIORES, reportar) };
  }

  const items = (data ?? []).slice().reverse();
  // El cursor ES un created_at: si el mensaje mas viejo de esta pagina no
  // trae uno, no hay siguiente pagina que pedir y se corta aqui en vez de
  // inventar una marca de tiempo que dejaria fuera mensajes reales.
  const nextCursor = items.length === safeLimit ? items[0]?.created_at ?? null : null;
  return { items, nextCursor };
}
