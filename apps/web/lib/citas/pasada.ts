import { diaSiguiente } from "@/lib/comunidades/eventos/hora-puebla";

interface HorarioDeCita {
  appointment_date: string;
  appointment_start: string;
  appointment_end: string;
}

/**
 * Una cita pasa cuando termina, no cuando empieza. `ahora` es la fecha y la hora
 * de Puebla, las que da partesEnPuebla. La de 23:30 a 00:30 guarda el dia en que
 * empieza y termina al siguiente.
 */
export function citaPasada(cita: HorarioDeCita, ahora: { fecha: string; hora: string }): boolean {
  const termina = cita.appointment_end <= cita.appointment_start ? diaSiguiente(cita.appointment_date) : cita.appointment_date;
  return `${termina} ${cita.appointment_end.slice(0, 5)}` < `${ahora.fecha} ${ahora.hora}`;
}
