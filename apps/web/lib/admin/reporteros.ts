import * as Sentry from "@sentry/nextjs";
import { publicProfileName } from "@vicino/shared";
import type { createClient } from "@/lib/supabase/server";

type Cliente = Awaited<ReturnType<typeof createClient>>;

export interface Reportero {
  id: string;
  nombre: string;
  user_id: string | null;
}

/**
 * Nombres de quienes reportaron, en una segunda consulta.
 *
 * reports.reporter_id solo tiene FK a auth.users, no a profiles, asi que el
 * embed `reporter:profiles!reporter_id(nombre)` que usaban las paginas del
 * panel de moderacion responde 400 PGRST200 ("Could not find a relationship
 * between 'reports' and 'profiles'") y, como ninguna miraba `error`, cada
 * cola se pintaba como "sin reportes pendientes" con reportes vivos. El
 * padron de perfiles se pide aparte, como ya se hacia con los targets.
 *
 * Si no se puede leer, queda en Sentry y la cola se ve igual, con «?» por nombre.
 */
export async function reporterosPorId(
  supabase: Cliente,
  ids: ReadonlyArray<string | null | undefined>,
): Promise<Map<string, Reportero>> {
  const unicos = [...new Set(ids.filter((id): id is string => typeof id === "string" && id.length > 0))];
  if (unicos.length === 0) return new Map();
  const { data, error } = await supabase.from("profiles").select("id, nombre, user_id, es_vendedor, seller_type, nombre_negocio").in("id", unicos);
  if (error) {
    Sentry.captureException(error, { tags: { action: "reporteros@moderation" } });
  }
  return new Map((data ?? []).map((p) => [p.id, { id: p.id, nombre: publicProfileName(p), user_id: p.user_id }]));
}

/**
 * Nombre de quien reporto, para «Reportado por …».
 *
 * reporter_id en NULL quiere decir que esa persona borro su cuenta: el reporte
 * se conserva sin ella (20261221204500_baja_conserva_reportes). El «?» queda
 * para lo otro: hay persona, pero su perfil no llego.
 */
export function nombreDeReportero(
  reporteros: ReadonlyMap<string, Reportero>,
  reporterId: string | null,
): string {
  if (reporterId === null) return "una cuenta eliminada";
  return publicProfileName(reporteros.get(reporterId), "?");
}
