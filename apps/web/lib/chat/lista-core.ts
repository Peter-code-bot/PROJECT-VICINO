import { reportarError } from "@/lib/observability/reportar";
import { comparar } from "@/lib/realtime/reconciliar-chat";
import type { Database } from "@/types/database.types";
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

const codigoDe = (error: unknown) => (error as { code?: string } | null)?.code;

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
    if (!PUEDE_SER_EL_MENSAJE.has(codigoDe(error))) throw error;
    return leerSinMensajes(ctx, error);
  }
}

async function leerSinMensajes(ctx: ContextoChat, porque: unknown): Promise<ChatLeido[]> {
  const { data } = await ctx.supabase
    .from("chats")
    .select(CHAT)
    .throwOnError()
    .or(deLaCuenta(ctx.userId))
    .order("updated_at", { ascending: false });
  reportarError(porque, { tags: { surface: "chat", query: "ultimo_mensaje" } });
  return data.map((chat) => ({ ...chat, messages: [] }));
}

/** Una fila de la lista: el chat con los dos perfiles, el titulo del ultimo producto y el ultimo mensaje. */
export type ChatDeLista = Omit<ChatLeido, "messages" | "deleted_at_comprador" | "deleted_at_vendedor"> & {
  /** Ya en texto para esta cuenta, o null si no hay nada que ensenar (ultimo-mensaje.ts). */
  ultimo_mensaje: string | null;
  /** Las que esta cuenta le puso a su cliente (conSusEtiquetas, en fila-de-chat.ts). No vienen de esta consulta. */
  etiquetas?: string[];
};

/** Cuantos chats ya leidos trae cada pagina. Lo que esta sin leer va aparte: sale todo con la primera. */
export const CHATS_POR_PAGINA = 30;
/** Los mas que la base da de una vez. */
export const MAX_CHATS_LEIDOS = 1000;

/** De donde se relee la lista de la cuenta con sesion (app/api/session), con los `leidos` que ya se ven. */
export const rutaDeChats = (leidos: number) => `/api/session/chats?leidos=${Math.min(leidos, MAX_CHATS_LEIDOS)}`;

/** Desde donde sigue la lista. Lo arma la base (mis_chats) y se le devuelve tal cual, con sus microsegundos. */
export interface CorteDeChats {
  fecha: string;
  id: string;
  desde: string;
}

export interface PaginaDeChats {
  visibleChats: ChatDeLista[];
  /** Null cuando no hay mas. */
  siguiente: CorteDeChats | null;
}

/**
 * Una pagina, de la funcion mis_chats (20261227000600_chats_por_paginas.sql). Los
 * ocultos y lo que se borro se quedan en la base. La base contesta por la sesion
 * del cliente; si en este navegador ya entro otra cuenta, no es la lista de `userId`.
 */
async function pedirPagina(
  { supabase, userId }: ContextoChat,
  pedido: Database["public"]["Functions"]["mis_chats"]["Args"],
): Promise<PaginaDeChats> {
  const { data } = await supabase.rpc("mis_chats", pedido).throwOnError();
  const pagina = data as unknown as {
    de: string | null;
    chats: Omit<ChatLeido, "deleted_at_comprador" | "deleted_at_vendedor">[];
    siguiente: CorteDeChats | null;
  };
  if (pagina.de !== userId) throw new Error("Tu sesión cambió a otra cuenta. Recarga la página para ver con cuál estás.");
  return {
    visibleChats: pagina.chats.map(({ messages, ...chat }) => ({ ...chat, ultimo_mensaje: vistaDelUltimoMensaje(messages[0], userId, null) })),
    siguiente: pagina.siguiente,
  };
}

/**
 * La pagina que sigue a ese corte. Trae tambien los que se movieron desde entonces: se
 * junta con unirChats. Si la base ya no tiene la funcion, trae la lista entera.
 */
export async function masChats(ctx: ContextoChat, { fecha, id, desde }: CorteDeChats): Promise<PaginaDeChats> {
  try {
    return await pedirPagina(ctx, { p_limite: CHATS_POR_PAGINA, p_antes_de: fecha, p_antes_de_id: id, p_desde: desde });
  } catch (error) {
    if (codigoDe(error) !== "PGRST202") throw error;
    return (await listaDeChats(ctx)).value;
  }
}

/** Los chats donde esta cuenta les vende a esas personas, por viejos que sean. */
export async function chatsDeClientes(ctx: ContextoChat, clientes: string[]): Promise<ChatDeLista[]> {
  return (await pedirPagina(ctx, { p_limite: MAX_CHATS_LEIDOS, p_clientes: clientes })).visibleChats;
}

/** Las dos juntas en el orden de la base. De un chat que este en ambas queda la copia que llego. */
export function unirChats(actuales: readonly ChatDeLista[], llegaron: readonly ChatDeLista[]): ChatDeLista[] {
  return [...new Map([...actuales, ...llegaron].map((chat) => [chat.id, chat])).values()].sort((a, b) => {
    if (a.updated_at === null || b.updated_at === null) return Number(b.updated_at === null) - Number(a.updated_at === null);
    return comparar({ created_at: b.updated_at, id: b.id }, { created_at: a.updated_at, id: a.id });
  });
}

/**
 * La lista de chats de una cuenta, con el cliente de esa cuenta. En el servidor
 * la llama getChatList (lib/chat-list-data.ts) con la cookie; en el navegador,
 * la bandeja para cada cuenta guardada. Isomorfo: ver contexto.ts.
 *
 * Con `leidos`, solo el principio: los `leidos` mas recientes y todo lo que esta
 * sin leer. Sin el, o mientras la base no tenga la funcion, la lista entera.
 *
 * Una consulta caida RECHAZA (throwOnError): nunca se convierte en una lista
 * vacia que parezca «sin chats».
 */
export async function listaDeChats(
  ctx: ContextoChat,
  leidos?: number,
): Promise<{ userId: string; value: PaginaDeChats & { userId: string } }> {
  const { userId } = ctx;
  let chats: ChatLeido[];
  if (leidos === undefined) chats = await leerChats(ctx);
  else {
    try {
      return { userId, value: { ...(await pedirPagina(ctx, { p_limite: leidos })), userId } };
    } catch (error) {
      const codigo = codigoDe(error);
      if (codigo === "PGRST202") chats = await leerChats(ctx);
      else if (PUEDE_SER_EL_MENSAJE.has(codigo)) chats = await leerSinMensajes(ctx, error);
      else throw error;
    }
  }

  // Filtrar chats ocultos para este usuario (soft delete)
  const visibleChats = chats.flatMap(({ messages, deleted_at_comprador, deleted_at_vendedor, ...chat }): ChatDeLista[] => {
    const perfilComprador = Array.isArray(chat.comprador) ? chat.comprador[0] : chat.comprador;
    const esComprador = perfilComprador?.id === userId;
    if (esComprador ? chat.oculto_para_comprador : chat.oculto_para_vendedor) return [];
    const borradoEn = esComprador ? deleted_at_comprador : deleted_at_vendedor;
    return [{ ...chat, ultimo_mensaje: vistaDelUltimoMensaje(messages[0], userId, borradoEn) }];
  });

  return { userId, value: { visibleChats, siguiente: null, userId } };
}
