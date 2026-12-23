import { reportarError } from "@/lib/observability/reportar";
import type { ContextoChat } from "./contexto";
import { vistaDelUltimoMensaje } from "./ultimo-mensaje";

const CHAT = `
      id, updated_at, no_leidos_comprador, no_leidos_vendedor,
      oculto_para_comprador, oculto_para_vendedor,
      deleted_at_comprador, deleted_at_vendedor,
      comprador:profiles!comprador_id(id, nombre, foto, es_vendedor, seller_type, nombre_negocio),
      vendedor:profiles!vendedor_id(id, nombre, foto, es_vendedor, seller_type, nombre_negocio),
      ultimo_producto:products_services!ultimo_producto_id(titulo)` as const;

const deLaCuenta = (userId: string) => `comprador_id.eq.${userId},vendedor_id.eq.${userId}`;

/**
 * La consulta, aparte para derivar de ella el tipo de la fila (ChatDeLista).
 * Trae tambien el ultimo mensaje de cada chat, con el mismo orden que la ventana
 * del chat (cargar-chat.ts); lo sirve idx_messages_chat. Quien ve que mensaje lo
 * decide la RLS, igual que ahi.
 */
function consultarChats({ supabase, userId }: ContextoChat) {
  return supabase
    .from("chats")
    .select(`${CHAT}, messages!messages_chat_id_fkey(autor_id, texto, attachments, message_type, created_at)` as const)
    .throwOnError()
    .or(deLaCuenta(userId))
    .order("updated_at", { ascending: false })
    .order("created_at", { referencedTable: "messages", ascending: false })
    .order("id", { referencedTable: "messages", ascending: false })
    .limit(1, { referencedTable: "messages" });
}

type ChatLeido = NonNullable<Awaited<ReturnType<typeof consultarChats>>["data"]>[number];

/** Sin permiso, sin la relacion o tardo de mas: puede ser por el mensaje y no por la lista. */
const PUEDE_SER_EL_MENSAJE: ReadonlySet<string | undefined> = new Set(["42501", "PGRST200", "57014"]);

/**
 * El ultimo mensaje es un anadido: si no se deja leer, la lista sale sin el. Los
 * demas fallos (la red, la sesion) siguen su camino: quien llama ya sabe cuando
 * reintentar, y pedir aqui otra vez los repetiria.
 */
async function leerChats(ctx: ContextoChat): Promise<ChatLeido[]> {
  try {
    return (await consultarChats(ctx)).data;
  } catch (error) {
    if (!PUEDE_SER_EL_MENSAJE.has((error as { code?: string } | null)?.code)) throw error;
    const { data } = await ctx.supabase
      .from("chats")
      .select(CHAT)
      .throwOnError()
      .or(deLaCuenta(ctx.userId))
      .order("updated_at", { ascending: false });
    reportarError(error, { tags: { surface: "chat", query: "ultimo_mensaje" } });
    return data.map((chat) => ({ ...chat, messages: [] }));
  }
}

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
  const chats = await leerChats(ctx);

  // Filtrar chats ocultos para este usuario (soft delete)
  const visibleChats = chats.flatMap(({ messages, deleted_at_comprador, deleted_at_vendedor, ...chat }): ChatDeLista[] => {
    const perfilComprador = Array.isArray(chat.comprador) ? chat.comprador[0] : chat.comprador;
    const esComprador = perfilComprador?.id === userId;
    if (esComprador ? chat.oculto_para_comprador : chat.oculto_para_vendedor) return [];
    const borradoEn = esComprador ? deleted_at_comprador : deleted_at_vendedor;
    return [{ ...chat, ultimo_mensaje: vistaDelUltimoMensaje(messages[0], userId, borradoEn) }];
  });

  return { userId, value: { visibleChats, userId } };
}
