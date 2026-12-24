import type { ContextoChat } from "../contexto";

export type ResultadoOcultar = { success: true } | { error: string };

/**
 * Oculta un chat solo del lado de la cuenta de `ctx`: su marca de oculto, su
 * deleted_at y sus no leidos, en cero. Un mensaje nuevo lo trae de vuelta y
 * cuenta solo ese. El otro lado no se toca. Lo llaman hideChat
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
    ? { oculto_para_comprador: true, deleted_at_comprador: new Date().toISOString(), no_leidos_comprador: 0 }
    : { oculto_para_vendedor: true, deleted_at_vendedor: new Date().toISOString(), no_leidos_vendedor: 0 };

  const { error } = await supabase
    .from("chats")
    .update(updates)
    .eq("id", chatId);

  if (error) return { error: error.message };
  return { success: true };
}
