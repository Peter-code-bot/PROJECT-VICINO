"use server";

/**
 * El muro de una comunidad: los eventos de sus publicaciones (la tarjeta del
 * evento va dentro de su publicacion) y fijar o quitar una fijada.
 *
 * SOLO se exportan funciones async: en un archivo "use server" cualquier otra
 * exportacion es un endpoint publico, y un export de tipo da 500.
 *
 * Mismo orden que actions.ts: sesion -> freno -> validador -> RPC ->
 * revalidatePath. Devuelve `{ data }` o `{ error }`; los errores de la base
 * pasan por traducirErrorComunidad y solo lo inesperado va a Sentry.
 */

import { headers } from "next/headers";
import * as Sentry from "@sentry/nextjs";
import { fijarPublicacionSchema, guardarPublicacionSchema, publicacionesGuardadasSchema } from "@vicino/shared";
import { z } from "zod";
import { revalidatePath } from "@/lib/revalidate-session";
import { createClient } from "@/lib/supabase/server";
import { enforce, getClientIp, readHeavyRateLimit, writeRateLimit } from "@/lib/rate-limit";
import {
  traducirErrorComunidad,
  CODIGO_CUOTA,
  CODIGO_PERMISO,
  CODIGO_NO_EXISTE,
  CODIGO_ARGUMENTO,
  CODIGO_DUPLICADO,
} from "@/lib/comunidades/errores";
import { leerBooleano, PAGINA_MURO, type CursorComunidad, type PostComunidad } from "@/lib/comunidades/tipos";
import { conAutoresVerificados } from "@/lib/comunidades/autores-verificados";
import { conFotosFirmadas } from "@/lib/comunidades/eventos/leer-eventos";
import { porQueNoHayUsuario } from "@/lib/comunidades/sin-usuario";
import type { EventoConFoto, EventoLeido } from "@/lib/comunidades/eventos/vista-evento";

/**
 * El tope de fijadas (23514), quien no manda o cuenta suspendida (42501), una
 * publicacion que ya no esta (P0002) o un comentario (22023): el sistema
 * funcionando, no un incidente.
 */
const CODIGOS_ESPERADOS = new Set([
  CODIGO_CUOTA,
  CODIGO_PERMISO,
  CODIGO_NO_EXISTE,
  CODIGO_ARGUMENTO,
  CODIGO_DUPLICADO,
]);

const TAGS_EVENTOS = { action: "eventos_de_publicaciones", area: "comunidades" } as const;
const TAGS_FIJAR = { action: "fijar_publicacion_comunidad", area: "comunidades" } as const;
const TAGS_GUARDAR = { action: "establecer_publicacion_guardada", area: "comunidades" } as const;
const TAGS_LISTA_GUARDADAS = { action: "publicaciones_guardadas", area: "comunidades" } as const;

/** El mismo mensaje que las demas acciones para una entrada que no sirve. */
const DATOS_INVALIDOS = "Datos inválidos.";

/** Ids de una pagina del muro: a lo mas comunidades_limite('pagina_muro'). */
const idsDePaginaSchema = z.array(z.string().uuid()).max(PAGINA_MURO);

/** A Sentry solo lo que no es un rechazo esperado; va antes del return para no perder `details`. */
function reportarSiInesperado(error: { code?: string }, tags: Record<string, string>): void {
  if (!error.code || !CODIGOS_ESPERADOS.has(error.code)) Sentry.captureException(error, { tags });
}

/**
 * Los eventos colgados de las publicaciones de una pagina del muro, con su
 * foto firmada. Los ocultos por moderacion no vuelven nunca, y una comunidad
 * que quien pregunta no ve da cero filas: esas publicaciones se pintan como
 * cualquier otra.
 */
export async function cargarEventosDePublicaciones(
  postIds: string[],
): Promise<{ data: EventoConFoto[] } | { error: string }> {
  const supabase = await createClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();
  if (!user) return { error: porQueNoHayUsuario(authError) };

  const freno = await enforce(readHeavyRateLimit, `read:${getClientIp(await headers())}`);
  if (!freno.ok) return { error: freno.error };

  const parsed = idsDePaginaSchema.safeParse(postIds);
  if (!parsed.success) return { error: DATOS_INVALIDOS };
  // Un uuid es el mismo en mayusculas o minusculas: se compara en minusculas.
  const ids = [...new Set(parsed.data.map((id) => id.toLowerCase()))];
  if (ids.length === 0) return { data: [] };

  const { data, error } = await supabase.rpc("eventos_de_publicaciones", { p_post_ids: ids });
  if (error) {
    reportarSiInesperado(error, TAGS_EVENTOS);
    return { error: traducirErrorComunidad(error) };
  }
  const filas: EventoLeido[] = data ?? [];
  return { data: await conFotosFirmadas(supabase, filas) };
}

/**
 * El mando fija (fijar true) o quita (false) una publicacion del muro. La
 * base revisa el mando, el tope de 3, que sea una publicacion raiz y que siga
 * visible; quitar siempre funciona para el mando. Repetir no falla.
 */
export async function fijarPublicacion(
  postId: string,
  fijar: boolean,
): Promise<{ data: { fijada: boolean } } | { error: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Inicia sesión para continuar." };

  const freno = await enforce(writeRateLimit, `write:${user.id}`);
  if (!freno.ok) return { error: freno.error };

  const parsed = fijarPublicacionSchema.safeParse({ postId, fijar });
  if (!parsed.success) return { error: DATOS_INVALIDOS };

  const { data, error } = await supabase.rpc("fijar_publicacion_comunidad", {
    p_post_id: parsed.data.postId,
    p_fijar: parsed.data.fijar,
  });
  if (error) {
    reportarSiInesperado(error, TAGS_FIJAR);
    return { error: traducirErrorComunidad(error) };
  }

  // Solo llega el id de la publicacion, no el de su comunidad: se revalida la
  // pagina de comunidad por su patron. Lleva el grupo de rutas porque las
  // etiquetas implicitas salen de la ruta del archivo
  // (next/dist/server/lib/implicit-tags.js); "page" alcanza solo esa pagina,
  // que es la unica que pinta fijadas.
  await revalidatePath("/(marketplace)/comunidades/[id]", "page");
  return { data: { fijada: leerBooleano(data, "fijada", parsed.data.fijar) } };
}

/** Una guardada es personal. Repetir la misma peticion conserva el estado. */
export async function establecerPublicacionGuardada(
  postId: string,
  guardada: boolean,
): Promise<{ data: { guardada: boolean } } | { error: string }> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: "Inicia sesión para continuar." };

  const freno = await enforce(writeRateLimit, `write:${user.id}`);
  if (!freno.ok) return { error: freno.error };

  const parsed = guardarPublicacionSchema.safeParse({ postId, guardada });
  if (!parsed.success) return { error: DATOS_INVALIDOS };

  const { data, error } = await supabase.rpc("establecer_publicacion_guardada", {
    p_post_id: parsed.data.postId,
    p_guardada: parsed.data.guardada,
  });
  if (error) {
    reportarSiInesperado(error, TAGS_GUARDAR);
    return { error: traducirErrorComunidad(error) };
  }

  // Refresca tambien la memoria de la sesion al visitar otro muro o hilo.
  await revalidatePath("/");
  await revalidatePath("/(marketplace)/comunidades/[id]", "page");
  await revalidatePath("/(marketplace)/comunidades/[id]/publicacion/[postId]", "page");
  return { data: { guardada: leerBooleano(data, "guardada", parsed.data.guardada) } };
}

/** Lista personal por instante de guardado, con total de publicaciones aun visibles. */
export async function cargarPublicacionesGuardadas(input: {
  cursor: CursorComunidad | null;
  limit?: number;
}): Promise<{ items: PostComunidad[]; nextCursor: CursorComunidad | null; total: number; error?: string }> {
  const vacio = { items: [], nextCursor: null, total: 0 };
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (!user) return { ...vacio, error: porQueNoHayUsuario(authError) };

  const freno = await enforce(readHeavyRateLimit, `read:${getClientIp(await headers())}`);
  if (!freno.ok) return { ...vacio, error: freno.error };

  const parsed = publicacionesGuardadasSchema.safeParse(input);
  if (!parsed.success) return { ...vacio, error: DATOS_INVALIDOS };
  const { cursor, limit } = parsed.data;

  const [pagina, conteo] = await Promise.all([
    supabase.rpc("publicaciones_guardadas", {
      cursor_time: cursor?.time,
      cursor_id: cursor?.id,
      result_limit: limit,
    }),
    supabase.rpc("total_publicaciones_guardadas"),
  ]);
  const error = pagina.error ?? conteo.error;
  if (error) {
    reportarSiInesperado(error, TAGS_LISTA_GUARDADAS);
    return { ...vacio, error: traducirErrorComunidad(error) };
  }

  const filas = pagina.data ?? [];
  const ultima = filas[filas.length - 1];
  return {
    items: await conAutoresVerificados(supabase, filas),
    nextCursor: filas.length === limit && ultima ? { time: ultima.guardada_at, id: ultima.id } : null,
    total: conteo.data ?? 0,
  };
}
