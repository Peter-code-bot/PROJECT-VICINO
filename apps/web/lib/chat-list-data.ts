import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import { createClient } from "@/lib/supabase/server";
import { usuarioOInvitado } from "@/lib/session-auth";
import { BANDEJA_WHATSAPP_ACTIVA } from "@/lib/whatsapp/bandera";
import * as Sentry from "@sentry/nextjs";

/**
 * Sesion que quien llama YA resolvio. La pagina de /chat pasa por
 * auth.getUser() para decidir el redirect de invitados y tiene el cliente en
 * la mano: aceptarlos evita un segundo viaje a Auth por navegacion solo para
 * volver a obtener el mismo id.
 */
export interface ChatListContext {
  supabase: SupabaseClient<Database>;
  userId: string;
}

export async function getChatList(ctx?: ChatListContext) {
  // Sin contexto (la ruta /api/session/chats, que no tiene a nadie delante)
  // la sesion se resuelve aqui, como siempre.
  const session = ctx ?? (await resolverSesion());
  if (!session) return null;
  const { supabase, userId } = session;
  // Get user's chats (y, en paralelo, las conversaciones de WhatsApp del
  // negocio: salen en la misma lista, con su etiqueta)
  const whatsappPromesa = getWhatsAppChats(supabase, userId);
  const { data: chats } = await supabase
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

  // Filtrar chats ocultos para este usuario (soft delete)
  const visibleChats = chats?.filter((chat) => {
    const compradorProfile = Array.isArray(chat.comprador) ? chat.comprador[0] : chat.comprador;
    const isBuyer = compradorProfile?.id === userId;
    return isBuyer ? !chat.oculto_para_comprador : !chat.oculto_para_vendedor;
  }) ?? [];

  const whatsapp = await whatsappPromesa;
  return { userId, value: { visibleChats, userId, whatsapp } };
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

async function getWhatsAppChats(supabase: SupabaseClient<Database>, userId: string): Promise<WhatsAppEnLista> {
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
