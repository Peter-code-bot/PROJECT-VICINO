import type { SupabaseClient } from "@supabase/supabase-js";
import { reportarError } from "@/lib/observability/reportar";
import type { Database } from "@/types/database.types";
import type { HorarioDeCitas } from "./turnos";

/** De qué hora a qué hora da citas una publicación, y cuánto duran; undefined si no se pudo leer. */
export async function leerHorario(supabase: SupabaseClient<Database>, publicacion: string): Promise<HorarioDeCitas | undefined> {
  const { data, error } = await supabase.from("products_services")
    .select("appointment_start_time, appointment_end_time, appointment_duration_minutes").eq("id", publicacion).maybeSingle();
  if (error) reportarError(error, { tags: { surface: "citas", query: "horario_de_citas" } });
  return data ?? undefined;
}
