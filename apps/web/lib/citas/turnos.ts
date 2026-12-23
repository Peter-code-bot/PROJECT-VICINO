import { diaSiguiente } from "../comunidades/eventos/hora-puebla";

/** El nombre de la regla en la base: lo dice al rechazar una cita que no cabe en el horario de la publicación. */
export const REGLA_DE_HORARIO = "Citas dentro del horario";

/** Como está en la publicación, "09:00" o "09:00:00". Lo que falta es lo de siempre: de 9 a 18, en citas de una hora. */
export interface HorarioDeCitas {
  appointment_start_time: string | null;
  appointment_end_time: string | null;
  appointment_duration_minutes: number | null;
}

/** En minutos desde 1970, para comparar horas de días distintos. */
export interface Rato { desde: number; hasta: number }
export interface Turno extends Rato { fecha: string; start: string; end: string; label: string }

export const UN_DIA = 24 * 60;

/** Las 0:00 de ese día, en los minutos de un rato. */
export const ceroHoras = (fecha: string) => Date.parse(fecha) / 60_000;

export function fmt12(h: number, m: number) {
  const p = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, "0")} ${p}`;
}

/**
 * Los turnos de la jornada que empieza `dia`, uno tras otro desde que abre. La base acepta todos
 * (20261228000900_citas_dentro_del_horario): si cambia lo que se ofrece aquí, cambia también allá.
 *
 * - Si cierra a una hora menor que la de abrir, pasa de medianoche, como un antro: de 20:00 a 02:00.
 * - Con la misma hora de inicio y de fin no hay ninguno. Puede querer decir «24 horas» o que el formulario se envió vacío,
 *   y no se ofrece lo que quien vende no dijo: la hoja lo explica.
 * - Una duración de 0 no avanzaría nunca. La base no la guarda (20260826210000); aquí cuenta como la de siempre.
 */
export function turnosDeLaJornada(dia: string, horario: HorarioDeCitas): Turno[] {
  const result: Turno[] = [];
  const [sh, sm] = (horario.appointment_start_time ?? "09:00").split(":").map(Number);
  const [eh, em] = (horario.appointment_end_time ?? "18:00").split(":").map(Number);

  const rawDur = horario.appointment_duration_minutes;
  const dur = Number.isFinite(rawDur) && (rawDur ?? 0) > 0 ? (rawDur as number) : 60;

  const start = (sh ?? 9) * 60 + (sm ?? 0);
  const rawEnd = (eh ?? 18) * 60 + (em ?? 0);

  if (rawEnd === start) return result;

  let cur = start;
  const end = rawEnd < start ? rawEnd + UN_DIA : rawEnd;
  const siguiente = diaSiguiente(dia);
  const cero = ceroHoras(dia);

  while (cur + dur <= end) {
    // Pasada la medianoche `cur` supera los 1440 minutos: sin el %24 saldría una hora "25:00", que no existe en la
    // columna y que fmt12 diría como PM cuando es la 1 de la mañana.
    const h = Math.floor(cur / 60) % 24;
    const m = cur % 60;
    const endMin = cur + dur;
    const eH = Math.floor(endMin / 60) % 24;
    const eM = endMin % 60;
    // Y la cita ya es del día siguiente: se guarda con esa fecha.
    const deMadrugada = cur >= UN_DIA;
    result.push({
      fecha: deMadrugada ? siguiente : dia,
      start: `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`,
      end: `${String(eH).padStart(2, "0")}:${String(eM).padStart(2, "0")}`,
      desde: cero + cur,
      hasta: cero + endMin,
      label: `${fmt12(h, m)} - ${fmt12(eH, eM)}`,
    });
    cur += dur;
  }
  return result;
}
