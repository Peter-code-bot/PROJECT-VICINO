import "server-only";

/**
 * Qué tiendas pueden conectar sus redes ellas mismas. La base solo se lo dice al servidor: antes de llamar aquí hay que
 * comprobar que quien pide es un administrador. No sale de audit_log, que solo guarda quién hizo cada cambio: ahí se puede
 * escribir sin la clave del panel.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { cleanDisplayName, publicProfileName } from "@vicino/shared";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Database } from "@/types/database.types";

export interface TiendaHabilitada {
  id: string;
  nombre: string;
  usuario: string | null;
  /** Quien dejó de vender sigue en la lista, pero no puede conectar. */
  vende: boolean;
}

/** De la que se agregó hace menos a la que se agregó hace más. */
export async function tiendasHabilitadas(delAdmin: SupabaseClient<Database>): Promise<TiendaHabilitada[]> {
  const { data: dentro, error } = await createAdminClient().rpc("tiendas_habilitadas_para_redes");
  if (error) throw error;
  if (dentro.length === 0) return [];

  const { data: perfiles } = await delAdmin.from("profiles").select("id, nombre, nombre_negocio, username, es_vendedor, seller_type")
    .in("id", dentro).throwOnError();
  // La que no aparece acaba de borrar su cuenta.
  return dentro.flatMap((tienda) => perfiles.filter(({ id }) => id === tienda)).map((perfil) => ({
    id: perfil.id,
    nombre: cleanDisplayName(publicProfileName(perfil, "Negocio")),
    usuario: perfil.username,
    vende: perfil.es_vendedor === true,
  }));
}
