import * as Sentry from "@sentry/nextjs";
import type { createClient } from "@/lib/supabase/server";

/**
 * Las mismas publicaciones, diciendo si su autor tiene la identidad aprobada.
 *
 * Las funciones del muro traen el nivel del autor, pero no esto: se lee aparte, con los
 * permisos de quien mira. Si no se pudo, queda avisado y el muro sale igual, sin el sello.
 */
export async function conAutoresVerificados<T extends { author_id: string }>(
  supabase: Awaited<ReturnType<typeof createClient>>,
  publicaciones: T[],
): Promise<(T & { author_verificada?: boolean })[]> {
  if (publicaciones.length === 0) return publicaciones;
  try {
    const autores = [...new Set(publicaciones.map(({ author_id }) => author_id))];
    const { data } = await supabase.from("profiles").select("id").in("id", autores).eq("is_verified", true).throwOnError();
    const verificados = new Set((data ?? []).map(({ id }) => id));
    return publicaciones.map((publicacion) => ({ ...publicacion, author_verificada: verificados.has(publicacion.author_id) }));
  } catch (error) {
    Sentry.captureException(error, { tags: { action: "autores_verificados" } });
    return publicaciones;
  }
}
