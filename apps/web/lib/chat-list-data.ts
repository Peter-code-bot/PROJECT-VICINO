import "server-only";
import * as Sentry from "@sentry/nextjs";
import { createClient } from "@/lib/supabase/server";
import { usuarioOInvitado } from "@/lib/session-auth";
import type { ContextoChat } from "@/lib/chat/contexto";
import { listaDeChats, type ChatDeLista } from "@/lib/chat/lista-core";
import { BANDEJA_WHATSAPP_ACTIVA } from "@/lib/whatsapp/bandera";

/**
 * Sesion que quien llama YA resolvio. La pagina de /chat pasa por
 * auth.getUser() para decidir el redirect de invitados y tiene el cliente en
 * la mano: aceptarlos evita un segundo viaje a Auth por navegacion solo para
 * volver a obtener el mismo id.
 */
export type ChatListContext = ContextoChat;

/** Lo que /chat pinta de la cuenta con sesion: sus chats de VICINO y sus conversaciones de WhatsApp. */
export interface ListaDeChatsDeSesion {
  userId: string;
  value: { visibleChats: ChatDeLista[]; userId: string; whatsapp: WhatsAppEnLista };
}

/**
 * La consulta de chats vive en lib/chat/lista-core.ts, que tambien corre en el
 * navegador (la lista de cada cuenta guardada). Las conversaciones de WhatsApp
 * se leen solo aqui, con la sesion de la cookie: son del negocio con sesion y
 * salen en la misma lista, con su etiqueta.
 */
export async function getChatList(ctx?: ChatListContext): Promise<ListaDeChatsDeSesion | null> {
  // Sin contexto (la ruta /api/session/chats, que no tiene a nadie delante)
  // la sesion se resuelve aqui, como siempre.
  const session = ctx ?? (await resolverSesion());
  if (!session) return null;
  // En paralelo. Un fallo de WhatsApp no tumba la lista de VICINO:
  // getWhatsAppChats lo reporta y lo marca en `error`.
  const [lista, whatsapp] = await Promise.all([listaDeChats(session), getWhatsAppChats(session)]);
  return { userId: lista.userId, value: { ...lista.value, whatsapp } };
}

/** Lo que la lista de /chat necesita de cada conversacion de WhatsApp. */
export interface WhatsAppChatItem {
  id: string;
  wa_id: string;
  nombre_perfil: string | null;
  ultimo_mensaje_texto: string | null;
  ultimo_mensaje_at: string | null;
  no_leidos: number;
}

/**
 * `null` cuando la bandeja esta apagada o el usuario no tiene un numero
 * conectado: la lista se pinta igual que siempre y no abre la suscripcion de
 * WhatsApp. Un fallo al leer NO tumba la lista de chats (seria perder los
 * chats de VICINO por culpa de WhatsApp): se reporta y se marca `error`.
 */
export type WhatsAppEnLista = { conversaciones: WhatsAppChatItem[]; error: boolean } | null;

const LIMITE_WHATSAPP_EN_LISTA = 100;

async function getWhatsAppChats({ supabase, userId }: ContextoChat): Promise<WhatsAppEnLista> {
  if (!BANDEJA_WHATSAPP_ACTIVA) return null;
  try {
    // La RLS ya limita ambas tablas al negocio con sesion; el filtro por
    // negocio_id es para que el plan use el indice, no por seguridad.
    const [canal, conversaciones] = await Promise.all([
      supabase.from("canales_whatsapp").select("id").eq("negocio_id", userId).maybeSingle(),
      supabase
        .from("conversaciones_whatsapp")
        .select("id, wa_id, nombre_perfil, ultimo_mensaje_texto, ultimo_mensaje_at, no_leidos")
        .eq("negocio_id", userId)
        .order("ultimo_mensaje_at", { ascending: false, nullsFirst: false })
        .limit(LIMITE_WHATSAPP_EN_LISTA),
    ]);
    if (canal.error || conversaciones.error) throw canal.error ?? conversaciones.error;
    if (!canal.data) return null;
    return { conversaciones: conversaciones.data ?? [], error: false };
  } catch (error) {
    Sentry.captureException(error, { tags: { surface: "chat", query: "chat_list_whatsapp" } });
    return { conversaciones: [], error: true };
  }
}

async function resolverSesion(): Promise<ChatListContext | null> {
  const supabase = await createClient();
  // Lanza si Auth no contesto: la ruta responde 503 y el cliente conserva la
  // lista; `null` queda solo para quien de verdad no tiene sesion (401).
  const user = await usuarioOInvitado(supabase);
  if (!user) return null;
  return { supabase, userId: user.id };
}
