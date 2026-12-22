import * as Sentry from "@sentry/nextjs";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";

export interface PublicacionDeCita {
  titulo: string;
  /** null si no tiene, si la cita ya termino o si no esta confirmada. */
  ubicacion: string | null;
}

/**
 * Con la publicacion en pausa, agotada o eliminada, quien agendo ya no puede
 * leerla y su cita llega sin ella. Esto da, por cita, que era y donde. Solo
 * pregunta por las que llegaron sin publicacion; las que no salgan aqui, la
 * pantalla dice que ya no estan visibles.
 */
export async function publicacionesDeCitas(
  supabase: SupabaseClient<Database>,
  citas: ReadonlyArray<{ id: string; products_services: unknown }>,
): Promise<Map<string, PublicacionDeCita>> {
  const sinPublicacion = citas.filter((cita) => !cita.products_services).map((cita) => cita.id);
  if (sinPublicacion.length === 0) return new Map();

  const { data, error } = await supabase.rpc("publicaciones_de_mis_citas", { p_citas: sinPublicacion });
  // PGRST202: la base todavia no tiene la funcion.
  if (error && error.code !== "PGRST202") {
    Sentry.captureException(error, { tags: { surface: "citas", query: "publicaciones_de_mis_citas" } });
  }
  return new Map((data ?? []).map(({ cita_id, titulo, ubicacion }) => [cita_id, { titulo, ubicacion }]));
}
