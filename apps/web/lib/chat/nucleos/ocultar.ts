import type { ContextoChat } from "../contexto";

export type ResultadoOcultar = { success: true } | { error: string };

/**
 * Oculta un chat solo del lado de la cuenta de `ctx`: su marca de oculto y su
 * deleted_at; el otro lado no se toca. Lo llaman hideChat
 * (app/(marketplace)/chat/actions.ts) con la cookie y, despues, la ruta del
 * chat como otra cuenta. Corre solo en el servidor; el rate limit y el
 * revalidatePath quedan en quien llama.
 */
export async function ocultarChat(ctx: ContextoChat, chatId: string): Promise<ResultadoOcultar> {
  const { supabase, userId } = ctx;
  const { data: chat } = await supabase
    .from("chats")
    .select("comprador_id, vendedor_id")
    .eq("id", chatId)
    .single();

  if (!chat) return { error: "Chat no encontrado" };
  if (chat.comprador_id !== userId && chat.vendedor_id !== userId)
    return { error: "Sin permiso" };

  const isBuyer = chat.comprador_id === userId;
  const updates = isBuyer
    ? { oculto_para_comprador: true, deleted_at_comprador: new Date().toISOString() }
    : { oculto_para_vendedor: true, deleted_at_vendedor: new Date().toISOString() };

  const { error } = await supabase
    .from("chats")
    .update(updates)
    .eq("id", chatId);

  if (error) return { error: error.message };
  return { success: true };
}
