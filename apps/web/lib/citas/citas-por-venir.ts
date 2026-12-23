import type { SupabaseClient } from "@supabase/supabase-js";
import { diaAnterior, partesEnPuebla } from "@/lib/comunidades/eventos/hora-puebla";
import { reportarError } from "@/lib/observability/reportar";
import type { Database } from "@/types/database.types";
import { diaDelTurno, type HorarioDeAtencion } from "./dias-de-atencion";
import { citaPasada } from "./pasada";

/** Cuántas citas hay por venir cada día de atención: 1 es lunes y 7 es domingo. */
export type CitasPorDia = Readonly<Partial<Record<number, number>>>;

/** Las citas confirmadas de una publicación que no han terminado, por día de atención; null si no se pudieron contar. */
export async function citasPorVenir(
  supabase: SupabaseClient<Database>, publicacion: string, horario: HorarioDeAtencion,
): Promise<CitasPorDia | null> {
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
  const dias = data.filter((cita) => !citaPasada(cita, ahora))
    .map((cita) => diaDelTurno(cita.appointment_date, cita.appointment_start, horario));
  return dias.reduce<CitasPorDia>((cuenta, dia) => ({ ...cuenta, [dia]: (cuenta[dia] ?? 0) + 1 }), {});
}
