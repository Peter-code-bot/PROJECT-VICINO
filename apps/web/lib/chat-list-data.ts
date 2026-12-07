import "server-only";
import { createClient } from "@/lib/supabase/server";
import { usuarioOInvitado } from "@/lib/session-auth";
import type { ContextoChat } from "@/lib/chat/contexto";
import { listaDeChats } from "@/lib/chat/lista-core";

/**
 * Sesion que quien llama YA resolvio. La pagina de /chat pasa por
 * auth.getUser() para decidir el redirect de invitados y tiene el cliente en
 * la mano: aceptarlos evita un segundo viaje a Auth por navegacion solo para
 * volver a obtener el mismo id.
 */
export type ChatListContext = ContextoChat;

/** La consulta vive en lib/chat/lista-core.ts, que tambien corre en el navegador. */
export async function getChatList(ctx?: ChatListContext): Promise<Awaited<ReturnType<typeof listaDeChats>> | null> {
  // Sin contexto (la ruta /api/session/chats, que no tiene a nadie delante)
  // la sesion se resuelve aqui, como siempre.
  const session = ctx ?? (await resolverSesion());
  if (!session) return null;
  return listaDeChats(session);
}

async function resolverSesion(): Promise<ChatListContext | null> {
  const supabase = await createClient();
  // Lanza si Auth no contesto: la ruta responde 503 y el cliente conserva la
  // lista; `null` queda solo para quien de verdad no tiene sesion (401).
  const user = await usuarioOInvitado(supabase);
  if (!user) return null;
  return { supabase, userId: user.id };
}
