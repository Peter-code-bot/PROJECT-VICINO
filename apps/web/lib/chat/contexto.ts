import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";

/**
 * Con quien corre una lectura del chat: el cliente de Supabase de UNA cuenta y
 * el id de esa misma cuenta. Quien lo arma responde de que sean de la misma: en
 * el servidor, el cliente de cookie y el usuario de getUser(); en el navegador,
 * el cliente de una cuenta guardada y su userId.
 *
 * Isomorfo a proposito, igual que lista-core.ts y cargar-chat.ts: sin
 * `server-only`, sin `next/*` y sin cookies, para que corran igual en el
 * servidor y en el navegador.
 */
export interface ContextoChat {
  supabase: SupabaseClient<Database>;
  userId: string;
}
