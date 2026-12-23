import type { ContextoChat } from "./contexto";
import { vistaDelUltimoMensaje } from "./ultimo-mensaje";

/**
 * La consulta, aparte para derivar de ella el tipo de la fila (ChatDeLista).
 * Trae tambien el ultimo mensaje de cada chat, con el mismo orden que la ventana
 * del chat (cargar-chat.ts); lo sirve idx_messages_chat. Quien ve que mensaje lo
 * decide la RLS, igual que ahi.
 */
function consultarChats({ supabase, userId }: ContextoChat) {
  return supabase
    .from("chats")
    .select(
      `
      id, updated_at, no_leidos_comprador, no_leidos_vendedor,
      oculto_para_comprador, oculto_para_vendedor,
      deleted_at_comprador, deleted_at_vendedor,
      comprador:profiles!comprador_id(id, nombre, foto, es_vendedor, seller_type, nombre_negocio),
      vendedor:profiles!vendedor_id(id, nombre, foto, es_vendedor, seller_type, nombre_negocio),
      ultimo_producto:products_services!ultimo_producto_id(titulo),
      messages!messages_chat_id_fkey(autor_id, texto, attachments, message_type, created_at)
    `
    ).throwOnError()
    .or(`comprador_id.eq.${userId},vendedor_id.eq.${userId}`)
    .order("updated_at", { ascending: false })
    .order("created_at", { referencedTable: "messages", ascending: false })
    .order("id", { referencedTable: "messages", ascending: false })
    .limit(1, { referencedTable: "messages" });
}

type ChatLeido = NonNullable<Awaited<ReturnType<typeof consultarChats>>["data"]>[number];

/** Una fila de la lista: el chat con los dos perfiles, el titulo del ultimo producto y el ultimo mensaje. */
export type ChatDeLista = Omit<ChatLeido, "messages" | "deleted_at_comprador" | "deleted_at_vendedor"> & {
  /** Ya en texto para esta cuenta, o null si no hay nada que ensenar (ultimo-mensaje.ts). */
  ultimo_mensaje: string | null;
};

/**
 * La lista de chats de una cuenta, con el cliente de esa cuenta. En el servidor
 * la llama getChatList (lib/chat-list-data.ts) con la cookie; en el navegador
 * servira para la lista de cada cuenta guardada. Isomorfo: ver contexto.ts.
 *
 * Una consulta caida RECHAZA (throwOnError): nunca se convierte en una lista
 * vacia que parezca «sin chats».
 */
export async function listaDeChats(
  ctx: ContextoChat,
): Promise<{ userId: string; value: { visibleChats: ChatDeLista[]; userId: string } }> {
  const { userId } = ctx;
  const { data: chats } = await consultarChats(ctx);

  // Filtrar chats ocultos para este usuario (soft delete)
  const visibleChats = chats?.flatMap(({ messages, deleted_at_comprador, deleted_at_vendedor, ...chat }): ChatDeLista[] => {
    const perfilComprador = Array.isArray(chat.comprador) ? chat.comprador[0] : chat.comprador;
    const esComprador = perfilComprador?.id === userId;
    if (esComprador ? chat.oculto_para_comprador : chat.oculto_para_vendedor) return [];
    const borradoEn = esComprador ? deleted_at_comprador : deleted_at_vendedor;
    return [{ ...chat, ultimo_mensaje: vistaDelUltimoMensaje(messages[0], userId, borradoEn) }];
  }) ?? [];

  return { userId, value: { visibleChats, userId } };
}
