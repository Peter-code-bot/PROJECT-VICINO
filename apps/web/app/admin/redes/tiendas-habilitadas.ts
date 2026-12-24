import "server-only";

/**
 * Qué tiendas pueden conectar sus redes ellas mismas. La base no deja leer esa lista, pero
 * anota cada cambio en audit_log, en la misma transacción, y eso sí lo lee un administrador
 * con su sesión: lo último que se hizo con cada tienda dice si puede.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { cleanDisplayName, publicProfileName } from "@vicino/shared";
import type { Database, Json } from "@/types/database.types";

export interface TiendaHabilitada {
  id: string;
  nombre: string;
  usuario: string | null;
  /** Quien dejó de vender sigue en la lista, pero no puede conectar. */
  vende: boolean;
}

const laDejo = (metadata: Json | null): boolean => (metadata as { habilitado?: unknown } | null)?.habilitado === true;

/** De la que se agregó hace menos a la que se agregó hace más. */
export async function tiendasHabilitadas(delAdmin: SupabaseClient<Database>): Promise<TiendaHabilitada[]> {
  const { data: cambios } = await delAdmin.from("audit_log").select("target_id, metadata").eq("action", "redes.habilitar")
    .order("created_at", { ascending: false }).throwOnError();
  // Vienen del más nuevo al más viejo: de cada tienda vale el primero que sale.
  const ultimos = new Map<string, boolean>();
  for (const { target_id: tienda, metadata } of cambios) {
    if (tienda && !ultimos.has(tienda)) ultimos.set(tienda, laDejo(metadata));
  }
  const dentro = [...ultimos].filter(([, puede]) => puede).map(([tienda]) => tienda);
  if (dentro.length === 0) return [];

  const { data: perfiles } = await delAdmin.from("profiles").select("id, nombre, nombre_negocio, username, es_vendedor, seller_type")
    .in("id", dentro).throwOnError();
  // La que no aparece borró su cuenta.
  return dentro.flatMap((tienda) => perfiles.filter(({ id }) => id === tienda)).map((perfil) => ({
    id: perfil.id,
    nombre: cleanDisplayName(publicProfileName(perfil, "Negocio")),
    usuario: perfil.username,
    vende: perfil.es_vendedor === true,
  }));
}
