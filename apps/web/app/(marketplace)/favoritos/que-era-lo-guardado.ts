import * as Sentry from "@sentry/nextjs";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";
import type { MotivoInactivo } from "./clasificar-favorito";

export interface LoQueEra {
  titulo: string;
  motivo: MotivoInactivo;
}

const MOTIVOS = ["pausado", "agotado", "eliminado"] as const satisfies readonly MotivoInactivo[];

const avisar = (error: unknown) =>
  Sentry.captureException(error, { level: "warning", tags: { surface: "favoritos", query: "titulos_de_mis_guardados" } });

/**
 * Lo guardado que quien vende pausó, agotó o eliminó llega sin publicación: la base ya no deja leerla. Esto dice cuál
 * era y qué pasó. Solo pregunta si llegó alguna así. La que no salga aquí, o si no se pudo preguntar, se queda como
 * «Publicación no disponible».
 */
export async function queEraLoGuardado(
  supabase: Pick<SupabaseClient<Database>, "rpc">,
  guardados: ReadonlyArray<{ products_services: unknown }>,
): Promise<ReadonlyMap<string, LoQueEra>> {
  if (guardados.every((guardado) => guardado.products_services)) return new Map();
  try {
    const { data, error } = await supabase.rpc("titulos_de_mis_guardados");
    // PGRST202: la base todavía no tiene la función.
    if (error && error.code !== "PGRST202") avisar(error);
    return new Map((data ?? []).map(({ id, titulo, motivo }): [string, LoQueEra] =>
      [id, { titulo, motivo: MOTIVOS.find((conocido) => conocido === motivo) ?? "no_disponible" }]));
  } catch (error) {
    avisar(error);
    return new Map();
  }
}
