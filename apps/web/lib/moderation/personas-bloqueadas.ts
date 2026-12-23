import "server-only";
import * as Sentry from "@sentry/nextjs";
import { cleanDisplayName, publicProfileName } from "@vicino/shared";
import { enTrozos } from "@/lib/admin/cuentas-fuera-de-metricas";
import { createAdminClient } from "@/lib/supabase/admin";
import type { createClient } from "@/lib/supabase/server";

export interface PersonaBloqueada {
  id: string;
  nombre: string;
  foto: string | null;
}

/** Cuando el nombre no se pudo leer o la cuenta está suspendida. */
const SIN_NOMBRE = "Persona bloqueada";

async function leerIdentidades(ids: string[]): Promise<Map<string, Omit<PersonaBloqueada, "id">>> {
  const admin = createAdminClient();
  const respuestas = await Promise.all(enTrozos(ids, 100).map((trozo) => admin
    .from("profiles")
    .select("id, nombre, foto, es_vendedor, seller_type, nombre_negocio, is_hidden")
    .in("id", trozo)
    .throwOnError()));
  return new Map(respuestas.flatMap(({ data }) => data)
    .filter(({ is_hidden }) => is_hidden === false)
    .map((perfil) => [perfil.id, { nombre: cleanDisplayName(publicProfileName(perfil)), foto: perfil.foto }]));
}

/**
 * A quién bloqueó quien tiene la sesión, primero lo más reciente; null si no se pudo leer.
 *
 * La regla de `profiles` esconde a la persona bloqueada también de quien la bloqueó: con la
 * sesión no hay nombre que leer. Se lee con el cliente de servicio, que se salta todas las
 * reglas, y por eso aquí no se recibe a quién buscar: los ids salen de `user_blocks`, leído
 * con la sesión.
 */
export async function leerPersonasBloqueadas(
  supabase: Awaited<ReturnType<typeof createClient>>,
  userId: string,
): Promise<PersonaBloqueada[] | null> {
  const { data: bloqueos, error } = await supabase
    .from("user_blocks")
    .select("blocked_id")
    .eq("blocker_id", userId)
    .order("created_at", { ascending: false });
  if (error) {
    Sentry.captureException(error, { tags: { surface: "bloqueados", query: "user_blocks" } });
    return null;
  }
  if (bloqueos.length === 0) return [];

  const ids = bloqueos.map(({ blocked_id }) => blocked_id);
  // Sin nombres se puede desbloquear igual.
  const identidades = await leerIdentidades(ids).catch((fallo: unknown) => {
    Sentry.captureException(fallo, { tags: { surface: "bloqueados", query: "profiles" } });
    return new Map<string, Omit<PersonaBloqueada, "id">>();
  });
  return ids.map((id) => ({ id, nombre: SIN_NOMBRE, foto: null, ...identidades.get(id) }));
}
