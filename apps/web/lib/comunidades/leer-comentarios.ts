import * as Sentry from "@sentry/nextjs";
import type { PostgrestError } from "@supabase/supabase-js";
import type { createClient } from "@/lib/supabase/server";
import type { ComentarioComunidad, CursorComunidad } from "./tipos";

/** La misma pagina que HiloPublicacion: el cursor solo vale si la pagina vino llena. */
const PAGINA = 30;
/** Cuantos de los ultimos se leen aparte en un hilo largo. */
const RECIENTES = 10;

export interface ComentariosDelHilo {
  comentarios: ComentarioComunidad[];
  cursor: CursorComunidad | null;
  /** Los ultimos del hilo, si entre ellos y `comentarios` faltan por cargar. */
  recientes: ComentarioComunidad[];
}

const alFinal = (filas: ComentarioComunidad[]): CursorComunidad | null => {
  const ultimo = filas[filas.length - 1];
  return filas.length === PAGINA && ultimo ? { time: ultimo.created_at, id: ultimo.id } : null;
};

/**
 * Los comentarios de un hilo al abrirlo: los primeros y, si no caben en una
 * pagina, tambien los ultimos. Quien llega por el aviso de un comentario nuevo
 * viene a leer ese, y sin ellos quedaba detras de «Cargar más».
 */
export async function leerComentarios(
  supabase: Awaited<ReturnType<typeof createClient>>,
  postId: string,
): Promise<ComentariosDelHilo & { error: PostgrestError | null }> {
  const { data, error } = await supabase.rpc("comentarios_de_publicacion", { p_post_id: postId, result_limit: PAGINA });
  const comentarios = data ?? [];
  const cursor = alFinal(comentarios);
  if (error || !cursor) return { comentarios, cursor, recientes: [], error };
  const sinRecientes = { comentarios, cursor, recientes: [], error: null };

  // La funcion solo pagina hacia adelante: se busca el que va justo antes de los ultimos.
  const { data: previo, error: errorPrevio } = await supabase
    .from("community_posts")
    .select("id, created_at")
    .eq("parent_post_id", postId)
    .eq("is_hidden", false)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .range(RECIENTES, RECIENTES)
    .maybeSingle();
  if (errorPrevio) Sentry.captureException(errorPrevio, { tags: { action: "community_posts@recientes" } });
  if (!previo) return sinRecientes;

  const faltanEnMedio = Date.parse(previo.created_at) > Date.parse(cursor.time);
  const { data: siguientes, error: errorSiguientes } = await supabase.rpc("comentarios_de_publicacion", {
    p_post_id: postId,
    cursor_time: faltanEnMedio ? previo.created_at : cursor.time,
    cursor_id: faltanEnMedio ? previo.id : cursor.id,
    result_limit: PAGINA,
  });
  if (errorSiguientes) {
    Sentry.captureException(errorSiguientes, { tags: { action: "comentarios_de_publicacion@recientes" } });
    return sinRecientes;
  }
  if (faltanEnMedio) return { ...sinRecientes, recientes: siguientes ?? [] };
  return { comentarios: [...comentarios, ...(siguientes ?? [])], cursor: alFinal(siguientes ?? []), recientes: [], error: null };
}
