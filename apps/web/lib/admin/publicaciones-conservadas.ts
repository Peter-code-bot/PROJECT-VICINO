import type { createClient } from "@/lib/supabase/server";

type Sesion = Awaited<ReturnType<typeof createClient>>;

export const AVISO_DE_CONSERVADA =
  "Ya se eliminó de la comunidad. Se conserva por un reporte de seguridad infantil y no se puede restaurar.";

/**
 * De esas publicaciones y comentarios de comunidad, los que ya se eliminaron y se
 * conservan por un reporte de seguridad infantil (20261223140000). Con su sesión solo
 * los lee un admin.
 *
 * Una base que todavía no tiene la columna (42703) no conserva ninguno.
 */
export async function publicacionesConservadas(
  sesion: Sesion,
  ids: ReadonlyArray<string>,
): Promise<{ conservadas: Set<string>; error: unknown }> {
  if (ids.length === 0) return { conservadas: new Set(), error: null };
  const { data, error } = await sesion
    .from("community_posts")
    .select("id")
    .in("id", ids)
    .not("eliminada_at", "is", null);
  if (error) return { conservadas: new Set(), error: error.code === "42703" ? null : error };
  return { conservadas: new Set(data.map(({ id }) => id)), error: null };
}
