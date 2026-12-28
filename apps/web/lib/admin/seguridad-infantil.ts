import * as Sentry from "@sentry/nextjs";
import type { ReportTargetType } from "@vicino/shared";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Un evento y la publicacion de su hilo se ocultan y se restauran juntos: cuentan
 * como uno. De esos contenidos, la otra mitad de cada uno -> el que se pidio.
 * community_events no se puede leer con ninguna sesion: llamar SOLO despues de
 * comprobar el rol.
 */
export async function otrasMitades(
  tipo: ReportTargetType,
  ids: ReadonlyArray<string>,
): Promise<{ mitades: Map<string, string>; error: unknown }> {
  if (tipo !== "community_event" && tipo !== "community_post") return { mitades: new Map(), error: null };
  const esEvento = tipo === "community_event";
  const { data, error } = await createAdminClient()
    .from("community_events")
    .select("id, post_id")
    .in(esEvento ? "id" : "post_id", ids);
  const mitades = new Map(
    (data ?? []).flatMap(({ id, post_id }): Array<[string, string]> => {
      if (!post_id) return [];
      return [esEvento ? [post_id, id] : [id, post_id]];
    }),
  );
  return { mitades, error };
}

/**
 * De esos contenidos, los que alguien reporto por seguridad infantil, con el
 * reporte abierto o ya cerrado, en el o en su otra mitad. Es lo que mira la base
 * al restaurar (vicino_guard.reportado_por_seguridad_infantil).
 *
 * Va con el cliente de servidor porque community_events no se puede leer con
 * ninguna sesion: llamar SOLO despues de comprobar el rol. Si algo no se pudo
 * leer, van todos como «sin_comprobar»: a un moderador le faltan los botones hasta
 * que recargue, y la pantalla dice por que.
 */
export type MarcaInfantil = true | "sin_comprobar";

export async function reportadosPorSeguridadInfantil(
  tipo: Exclude<ReportTargetType, "user">,
  ids: ReadonlyArray<string>,
): Promise<Map<string, MarcaInfantil>> {
  const unicos = [...new Set(ids)];
  if (unicos.length === 0) return new Map();

  const { mitades, error: errorMitades } = await otrasMitades(tipo, unicos);
  if (errorMitades) return todosPorSiAcaso(errorMitades, unicos);

  const { data, error } = await createAdminClient()
    .from("reports")
    .select("target_id")
    .eq("reason", "child_safety")
    .in("target_id", [...unicos, ...mitades.keys()]);
  if (error) return todosPorSiAcaso(error, unicos);
  return new Map(data.map(({ target_id }) => [mitades.get(target_id) ?? target_id, true]));
}

function todosPorSiAcaso(error: unknown, ids: string[]): Map<string, MarcaInfantil> {
  Sentry.captureException(error, { tags: { action: "seguridad_infantil@moderation" } });
  return new Map(ids.map((id) => [id, "sin_comprobar"]));
}
