import "server-only";
import * as Sentry from "@sentry/nextjs";
import type { PostgrestError } from "@supabase/supabase-js";
import type { createClient } from "@/lib/supabase/server";
import { conAutoresVerificados } from "../autores-verificados";
import { esErrorDePermiso, esErrorNoDisponible } from "../errores";
import { firmarImagenesComunidad } from "../media";
import type { ComentarioComunidad, CursorComunidad, PostComunidad } from "../tipos";
import type { EventoConFoto, EventoLeido } from "./vista-evento";

type ClienteServidor = Awaited<ReturnType<typeof createClient>>;

/** Lo mismo que pide la base por omision (eventos_de_comunidad acota de 1 a 50). */
export const PAGINA_EVENTOS = 30;

/** La misma pagina que HiloPublicacion: el cursor solo vale si la pagina vino llena. */
const PAGINA_COMENTARIOS = 30;

/** El uuid mas alto: con el created_at del hilo, la primera fila DESC del muro es el hilo. */
const UUID_MAXIMO = "ffffffff-ffff-ffff-ffff-ffffffffffff";

/** Lo que HiloPublicacion necesita para pintar los comentarios de un evento. */
export interface HiloDeEvento {
  post: PostComunidad;
  comentarios: ComentarioComunidad[];
  cursor: CursorComunidad | null;
}

/**
 * Firma en el servidor las fotos de los eventos (bucket privado
 * community-media, una peticion para todas). Una foto que no se puede firmar
 * sale con foto_url null y la tarjeta sigue sin ella. `alFallar`: ver
 * firmarImagenesComunidad.
 */
export async function conFotosFirmadas<T extends Pick<EventoLeido, "foto_path">>(
  supabase: ClienteServidor,
  filas: T[],
  alFallar?: (error: unknown) => void,
): Promise<Array<T & { foto_url: string | null }>> {
  const rutas = [
    ...new Set(filas.map((f) => f.foto_path).filter((r): r is string => typeof r === "string" && r.length > 0)),
  ];
  const firmas = await firmarImagenesComunidad(supabase, rutas, alFallar);
  return filas.map((f) => ({
    ...f,
    foto_url: typeof f.foto_path === "string" ? (firmas.get(f.foto_path) ?? null) : null,
  }));
}

/**
 * Eventos de una comunidad con sus fotos firmadas: los proximos (cancelados
 * incluidos) o los pasados. Cero filas tambien si quien pregunta no ve la
 * comunidad: eventos_de_comunidad no lo distingue a proposito.
 */
export async function leerEventosConFoto(
  supabase: ClienteServidor,
  communityId: string,
  pasados: boolean,
): Promise<{ data: EventoConFoto[] } | { error: PostgrestError }> {
  const { data, error } = await supabase.rpc("eventos_de_comunidad", {
    p_community_id: communityId,
    p_pasados: pasados,
    p_limite: PAGINA_EVENTOS,
  });
  if (error) return { error };
  const filas: EventoLeido[] = data ?? [];
  return { data: await conFotosFirmadas(supabase, filas) };
}

/**
 * El hilo de un evento, leido como la pagina de una publicacion
 * (publicacion/[postId]/page.tsx): la fila cruda solo por su created_at, y la
 * publicacion por feed_muro_comunidad, que aplica las reglas del muro
 * (privada, oculta, bloqueo). null si el evento no tiene hilo (se borro) o si
 * el hilo no se ve: la pagina del evento se queda sin comentarios.
 */
export async function leerHiloDeEvento(
  supabase: ClienteServidor,
  communityId: string,
  postId: string | null,
): Promise<HiloDeEvento | null> {
  if (!postId) return null;

  const { data: fila, error } = await supabase
    .from("community_posts")
    .select("id, created_at, community_id, parent_post_id")
    .eq("id", postId)
    .eq("community_id", communityId)
    .maybeSingle();
  if (error) {
    Sentry.captureException(error, { tags: { action: "community_posts@evento" } });
    return null;
  }
  // Un hilo es una publicacion raiz; un comentario no es hilo de nada.
  if (!fila || fila.parent_post_id) return null;

  const [postR, comentariosR] = await Promise.all([
    supabase.rpc("feed_muro_comunidad", {
      p_community_id: communityId,
      cursor_time: fila.created_at,
      cursor_id: UUID_MAXIMO,
      result_limit: 1,
    }),
    supabase.rpc("comentarios_de_publicacion", { p_post_id: postId, result_limit: PAGINA_COMENTARIOS }),
  ]);
  // P0002 (comunidad archivada u oculta entre una lectura y otra) y 42501
  // (dejo de poder verla) son estados esperados, no incidentes.
  if (postR.error && !esErrorNoDisponible(postR.error) && !esErrorDePermiso(postR.error)) {
    Sentry.captureException(postR.error, { tags: { action: "feed_muro_comunidad@evento" } });
  }
  if (comentariosR.error && !esErrorNoDisponible(comentariosR.error) && !esErrorDePermiso(comentariosR.error)) {
    Sentry.captureException(comentariosR.error, { tags: { action: "comentarios_de_publicacion@evento" } });
  }

  const [post] = await conAutoresVerificados(supabase, postR.data ?? []);
  if (!post || post.id !== postId) return null;

  const comentarios = comentariosR.data ?? [];
  const ultimo = comentarios[comentarios.length - 1];
  return {
    post,
    comentarios,
    cursor: comentarios.length === PAGINA_COMENTARIOS && ultimo ? { time: ultimo.created_at, id: ultimo.id } : null,
  };
}
