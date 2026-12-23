import * as Sentry from "@sentry/nextjs";
import type { createClient } from "@/lib/supabase/server";

type Cliente = Awaited<ReturnType<typeof createClient>>;

export interface CuentaQuePublica {
  /** Tiene la identidad aprobada. */
  verificada: boolean;
}

/** Los ids viajan en la dirección de la consulta: de cien en cien cabe siempre. */
const POR_CONSULTA = 100;

/**
 * De cada publicación, la cuenta que la publica.
 *
 * search_nearby_products_v4 trae el nombre y el nivel de quien publica, pero no si tiene la
 * identidad aprobada: se lee aparte, con los permisos de quien mira. Si no se pudo, queda
 * avisado y contesta vacío: las publicaciones salen igual, sin el sello.
 */
export async function leerCuentas(supabase: Cliente, publicaciones: readonly string[]): Promise<Map<string, CuentaQuePublica>> {
  const ids = [...new Set(publicaciones)];
  const tandas = Array.from({ length: Math.ceil(ids.length / POR_CONSULTA) }, (_, i) => ids.slice(i * POR_CONSULTA, (i + 1) * POR_CONSULTA));
  try {
    const respuestas = await Promise.all(tandas.map((tanda) =>
      supabase.from("products_services").select("id, profiles!inner(is_verified)").in("id", tanda).throwOnError()));
    return new Map(respuestas.flatMap(({ data }) => data ?? []).map(({ id, profiles }) => {
      const perfil = Array.isArray(profiles) ? profiles[0] : profiles;
      return [id, { verificada: perfil?.is_verified === true }];
    }));
  } catch (error) {
    Sentry.captureException(error, { tags: { action: "cuentas_de_publicaciones" } });
    return new Map();
  }
}

/** Las mismas publicaciones, con la identidad de quien publica dentro de su perfil. */
export function conIdentidad<T extends { id: string; profiles?: unknown }>(
  publicaciones: readonly T[],
  cuentas: ReadonlyMap<string, CuentaQuePublica>,
): T[] {
  return publicaciones.map((publicacion) => {
    const { profiles } = publicacion;
    if (typeof profiles !== "object" || profiles === null || Array.isArray(profiles)) return publicacion;
    return { ...publicacion, profiles: { ...profiles, is_verified: cuentas.get(publicacion.id)?.verificada } };
  });
}
