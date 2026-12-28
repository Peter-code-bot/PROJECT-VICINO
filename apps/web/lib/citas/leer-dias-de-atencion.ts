import type { SupabaseClient } from "@supabase/supabase-js";
import { reportarError } from "@/lib/observability/reportar";
import type { Database } from "@/types/database.types";
import type { DiasDeAtencion } from "./dias-de-atencion";

/**
 * Los días que atiende una publicación; undefined si no se pudieron leer, que no es lo mismo que «todos». Van en su
 * propia consulta: en una base que todavía no tiene la columna (42703) solo faltan ellos, y ahí se atiende todos los días.
 */
export async function leerDiasDeAtencion(supabase: SupabaseClient<Database>, publicacion: string): Promise<DiasDeAtencion | undefined> {
  const { data, error } = await supabase.from("products_services").select("appointment_days").eq("id", publicacion).maybeSingle();
  if (error?.code === "42703") return null;
  if (error) reportarError(error, { tags: { surface: "citas", query: "dias_de_atencion" } });
  return data?.appointment_days;
}
