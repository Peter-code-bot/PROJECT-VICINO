import type { ContextoChat } from "../contexto";

export type ResultadoNoLeidos = { count: number; userId: string; error: string | null };

/**
 * Los mensajes no leidos de la cuenta de `ctx`, sumando los chats donde compra
 * y donde vende. En el servidor lo llama getTotalUnreadChats
 * (app/(marketplace)/chat/actions.ts) con la cookie; en el navegador servira
 * para el contador de cada cuenta guardada. Isomorfo: ver contexto.ts.
 */
export async function contarNoLeidos(ctx: ContextoChat): Promise<ResultadoNoLeidos> {
  const { supabase, userId } = ctx;
  const [{ data: buyerChats, error: buyerError }, { data: sellerChats, error: sellerError }] = await Promise.all([
    supabase.from("chats").select("no_leidos_comprador").eq("comprador_id", userId),
    supabase.from("chats").select("no_leidos_vendedor").eq("vendedor_id", userId),
  ]);

  if (buyerError || sellerError) return { count: 0, userId, error: "No se pudo actualizar el contador" };
  return { userId, error: null, count: (
    (buyerChats?.reduce((sum, c) => sum + (c.no_leidos_comprador ?? 0), 0) ?? 0) +
    (sellerChats?.reduce((sum, c) => sum + (c.no_leidos_vendedor ?? 0), 0) ?? 0)
  ) };
}
