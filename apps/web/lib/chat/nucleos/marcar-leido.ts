import * as Sentry from "@sentry/nextjs";
import { markChatReadSchema } from "@vicino/shared";
import type { ContextoChat } from "../contexto";

export type ResultadoLeido = { ok: boolean; status: 200 | 400 | 404 | 503 };

/**
 * Marca como leidos los mensajes de un chat para la cuenta de `ctx`. Lo llaman
 * markAsRead (app/(marketplace)/chat/actions.ts) con la cookie y, despues, la
 * ruta del chat como otra cuenta. Corre solo en el servidor y no aplica rate
 * limit: eso queda en quien llama.
 */
export async function marcarLeido(ctx: ContextoChat, chatId: string): Promise<ResultadoLeido> {
  const { supabase, userId } = ctx;
  const parsed = markChatReadSchema.safeParse({ chat_id: chatId });
  if (!parsed.success) return { ok: false, status: 400 };

  // Verify membership here as well: historical DB definitions of this
  // SECURITY DEFINER RPC differ. Never trust a client-supplied user ID.
  const { data: chat, error: chatError } = await supabase.from("chats")
    .select("comprador_id, vendedor_id").eq("id", parsed.data.chat_id).maybeSingle();
  if (chatError) return { ok: false, status: 503 };
  if (!chat || (chat.comprador_id !== userId && chat.vendedor_id !== userId)) return { ok: false, status: 404 };

  // mark_messages_as_read es SECURITY DEFINER y levanta 'unauthenticated',
  // 'chat not found' o 'forbidden: no eres participante de este chat' como
  // excepcion. El await pelado descartaba el { error } entero, asi que un
  // contador de no leidos pegado no dejaba rastro en ningun lado.
  const { error: markReadErr } = await supabase.rpc("mark_messages_as_read", {
    p_chat_id: parsed.data.chat_id,
    p_user_id: userId,
  });

  // Solo se registra: marcar leido es un efecto secundario de abrir el chat y
  // no debe romper nada de cara al usuario. Sentry conserva el `details` de
  // Postgres, que es donde el motor nombra la columna o la policy. Ni el id del
  // chat ni el de la cuenta (regla de 18a).
  if (markReadErr) {
    Sentry.captureException(markReadErr, {
      tags: { action: "markAsRead" },
      extra: {
        code: markReadErr.code,
        details: markReadErr.details,
        hint: markReadErr.hint,
      },
    });
    return { ok: false, status: 503 };
  }
  return { ok: true, status: 200 };
}
