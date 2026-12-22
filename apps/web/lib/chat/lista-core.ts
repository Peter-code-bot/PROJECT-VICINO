import type { ContextoChat } from "./contexto";

/** La consulta, aparte para derivar de ella el tipo de la fila (ChatDeLista). */
function consultarChats({ supabase, userId }: ContextoChat) {
  return supabase
    .from("chats")
    .select(
      `
      id, updated_at, no_leidos_comprador, no_leidos_vendedor,
      oculto_para_comprador, oculto_para_vendedor,
      comprador:profiles!comprador_id(id, nombre, foto, es_vendedor, seller_type, nombre_negocio),
      vendedor:profiles!vendedor_id(id, nombre, foto, es_vendedor, seller_type, nombre_negocio),
      ultimo_producto:products_services!ultimo_producto_id(titulo)
    `
    ).throwOnError()
    .or(`comprador_id.eq.${userId},vendedor_id.eq.${userId}`)
    .order("updated_at", { ascending: false });
}

/** Una fila de la lista: el chat con los dos perfiles y el titulo del ultimo producto. */
export type ChatDeLista = NonNullable<Awaited<ReturnType<typeof consultarChats>>["data"]>[number];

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
  const visibleChats = chats?.filter((chat) => {
    const perfilComprador = Array.isArray(chat.comprador) ? chat.comprador[0] : chat.comprador;
    const esComprador = perfilComprador?.id === userId;
    return esComprador ? !chat.oculto_para_comprador : !chat.oculto_para_vendedor;
  }) ?? [];

  return { userId, value: { visibleChats, userId } };
}
