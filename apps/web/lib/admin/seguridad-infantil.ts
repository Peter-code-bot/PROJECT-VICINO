import * as Sentry from "@sentry/nextjs";
import type { ReportTargetType } from "@vicino/shared";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * De esos contenidos, los que alguien reporto por seguridad infantil, con el
 * reporte abierto o ya cerrado. Un evento y la publicacion de su hilo cuentan
 * como uno. Es lo que mira la base al restaurar
 * (vicino_guard.reportado_por_seguridad_infantil).
 *
 * Va con el cliente de servidor porque community_events no se puede leer con
 * ninguna sesion: llamar SOLO despues de comprobar el rol. Si algo no se pudo
 * leer, van todos: a un moderador le faltan los botones hasta que recargue.
 */
export async function reportadosPorSeguridadInfantil(
  tipo: Exclude<ReportTargetType, "user">,
  ids: ReadonlyArray<string>,
): Promise<Set<string>> {
  const unicos = [...new Set(ids)];
  if (unicos.length === 0) return new Set();
  const admin = createAdminClient();

  // La otra mitad de cada uno: el hilo de un evento, o el evento de un hilo.
  let parejas = new Map<string, string>();
  if (tipo === "community_event" || tipo === "community_post") {
    const esEvento = tipo === "community_event";
    const { data, error } = await admin
      .from("community_events")
      .select("id, post_id")
      .in(esEvento ? "id" : "post_id", unicos);
    if (error) return todosPorSiAcaso(error, unicos);
    parejas = new Map(
      data.flatMap(({ id, post_id }): Array<[string, string]> => {
        if (!post_id) return [];
        return [esEvento ? [post_id, id] : [id, post_id]];
      }),
    );
  }

  const { data, error } = await admin
    .from("reports")
    .select("target_id")
    .eq("reason", "child_safety")
    .in("target_id", [...unicos, ...parejas.keys()]);
  if (error) return todosPorSiAcaso(error, unicos);
  return new Set(data.map(({ target_id }) => parejas.get(target_id) ?? target_id));
}

function todosPorSiAcaso(error: unknown, ids: string[]): Set<string> {
  Sentry.captureException(error, { tags: { action: "seguridad_infantil@moderation" } });
  return new Set(ids);
}
