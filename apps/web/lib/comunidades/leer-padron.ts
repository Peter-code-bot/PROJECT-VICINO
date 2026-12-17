import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import {
  PAGINA_PADRON,
  SELECT_PADRON,
  filtroPadronDespuesDe,
  normalizarPadron,
  siguienteCursorPadron,
  type CursorPadron,
  type FilaPadron,
} from "./miembros";
import type { MiembroComunidad } from "./tipos";

export interface PaginaPadron {
  items: MiembroComunidad[];
  /** null cuando la pagina vino corta: no hay mas. */
  cursor: CursorPadron | null;
}

/**
 * Una pagina del padron (los que siguen dentro), en orden ascendente por
 * (joined_at, user_id). El cursor sale de las filas CRUDAS, no de las que
 * sobreviven a normalizarPadron: una fila sin perfil se descarta al pintar
 * pero igual cuenta para paginar. Devuelve el error de PostgREST tal cual.
 */
export async function leerPaginaPadron(
  supabase: SupabaseClient<Database>,
  communityId: string,
  cursor: CursorPadron | null,
): Promise<{ data: PaginaPadron } | { error: unknown }> {
  let consulta = supabase
    .from("community_members")
    .select(SELECT_PADRON)
    .eq("community_id", communityId)
    .is("left_at", null);
  if (cursor) consulta = consulta.or(filtroPadronDespuesDe(cursor));
  const { data, error } = await consulta
    .order("joined_at", { ascending: true })
    .order("user_id", { ascending: true })
    .limit(PAGINA_PADRON);
  if (error) return { error };
  const filas = (data ?? []) as unknown as FilaPadron[];
  return {
    data: { items: normalizarPadron(filas), cursor: siguienteCursorPadron(filas, PAGINA_PADRON) },
  };
}
