import type { ContextoChat } from "../contexto";

export type ResultadoNoLeidos = { count: number; userId: string; error: string | null };

const fallo = (userId: string): ResultadoNoLeidos => ({ count: 0, userId, error: "No se pudo actualizar el contador" });

/**
 * Los mensajes no leidos de la cuenta de `ctx`, sumando los chats donde compra
 * y donde vende que se ven en su lista. Los suma la base (mis_chats_sin_leer,
 * 20261227000600). En el servidor lo llaman el marco de la app y
 * getTotalUnreadChats (app/(marketplace)/chat/actions.ts) con la cookie; en el
 * navegador, el contador de cada cuenta guardada. Isomorfo: ver contexto.ts.
 * send-push cuenta los mismos chats para el icono del telefono.
 */
export async function contarNoLeidos(ctx: ContextoChat): Promise<ResultadoNoLeidos> {
  const { supabase, userId } = ctx;
  const { data, error } = await supabase.rpc("mis_chats_sin_leer").single();
  if (!error) return { count: data.mensajes, userId, error: null };
  // PGRST202: la base todavia no tiene la funcion.
  return error.code === "PGRST202" ? sumarLosDosLados(ctx) : fallo(userId);
}

async function sumarLosDosLados({ supabase, userId }: ContextoChat): Promise<ResultadoNoLeidos> {
  const [{ data: buyerChats, error: buyerError }, { data: sellerChats, error: sellerError }] = await Promise.all([
    supabase.from("chats").select("no_leidos_comprador").eq("comprador_id", userId).not("oculto_para_comprador", "is", true),
    supabase.from("chats").select("no_leidos_vendedor").eq("vendedor_id", userId).not("oculto_para_vendedor", "is", true),
  ]);

  if (buyerError || sellerError) return fallo(userId);
  return { userId, error: null, count: (
    (buyerChats?.reduce((sum, c) => sum + (c.no_leidos_comprador ?? 0), 0) ?? 0) +
    (sellerChats?.reduce((sum, c) => sum + (c.no_leidos_vendedor ?? 0), 0) ?? 0)
  ) };
}
