import type { SupabaseClient } from "@supabase/supabase-js";
import { diaAnterior, partesEnPuebla } from "@/lib/comunidades/eventos/hora-puebla";
import { reportarError } from "@/lib/observability/reportar";
import type { Database } from "@/types/database.types";
import { diaDelTurno, type HorarioDeAtencion } from "./dias-de-atencion";
import { citaPasada } from "./pasada";

/** Una cita confirmada que no ha terminado. */
export interface CitaPorVenir {
  /** De qué día de atención es: 1 es lunes y 7 es domingo. */
  dia: number;
  /** "09:00". */
  empieza: string;
  termina: string;
}

/** Las de una publicación; null si no se pudieron leer. */
export async function citasPorVenir(
  supabase: SupabaseClient<Database>, publicacion: string, horario: HorarioDeAtencion,
): Promise<CitaPorVenir[] | null> {
  const ahora = partesEnPuebla(new Date().toISOString());
  const { data, error } = await supabase
    .from("appointments")
    .select("appointment_date, appointment_start, appointment_end")
    .eq("product_id", publicacion)
    .eq("status", "confirmed")
    // Desde ayer: la de 23:30 a 00:30 sigue en curso pasada la medianoche.
    .gte("appointment_date", diaAnterior(ahora.fecha));
  if (error) {
    reportarError(error, { tags: { surface: "citas", query: "citas_por_venir" } });
    return null;
  }
  return data.filter((cita) => !citaPasada(cita, ahora)).map((cita) => ({
    dia: diaDelTurno(cita.appointment_date, cita.appointment_start, horario),
    empieza: cita.appointment_start.slice(0, 5),
    termina: cita.appointment_end.slice(0, 5),
  }));
}
