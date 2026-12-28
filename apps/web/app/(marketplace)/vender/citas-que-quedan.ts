import type { CitaPorVenir } from "@/lib/citas/citas-por-venir";
import { cabeEnElHorario, enLista, type DIAS_DE_LA_SEMANA, type HorarioDeAtencion } from "@/lib/citas/dias-de-atencion";

/** Al publicar, undefined: todavía no hay. null si no se pudieron leer. */
export type CitasPorVenir = readonly CitaPorVenir[] | null | undefined;

// Una cita ya apartada no se cancela sola. Al apagar un día, recortar el horario o dejar de dar citas, el formulario
// dice cuántas quedan. `donde` va pegado a «por venir» o a «citas».
function cuantasQuedan(total: number, donde = ""): string | null {
  if (total === 0) return null;
  return total === 1
    ? `Tienes 1 cita por venir${donde}. Se queda apartada: si no puedes atenderla, cancélala en «Mis citas».`
    : `Tienes ${total} citas por venir${donde}. Se quedan apartadas: si no puedes atenderlas, cancélalas en «Mis citas».`;
}

const sinSaber = (donde = ""): string =>
  `No pudimos ver si ya tienes citas${donde}. Si las hay, se quedan apartadas: revísalas en «Mis citas».`;

export function citasEnDiasApagados(citas: CitasPorVenir, apagados: ReadonlyArray<(typeof DIAS_DE_LA_SEMANA)[number]>): string | null {
  if (citas === undefined || apagados.length === 0) return null;
  if (citas === null) return sinSaber(" los días que apagaste");
  const conCitas = apagados.filter(({ dia }) => citas.some((cita) => cita.dia === dia));
  const total = citas.filter((cita) => conCitas.some(({ dia }) => dia === cita.dia)).length;
  return cuantasQuedan(total, ` en ${enLista(conCitas.map(({ nombre }) => nombre))}`);
}

/** `cambio`: si el horario ya no es el guardado. Cuando no se pudieron leer, antes de eso no hay nada que decir. */
export function citasFueraDelHorario(citas: CitasPorVenir, horario: HorarioDeAtencion, cambio: boolean): string | null {
  if (citas === null) return cambio ? sinSaber(" fuera de ese horario") : null;
  return cuantasQuedan((citas ?? []).filter((cita) => !cabeEnElHorario(cita, horario)).length, " fuera de ese horario");
}

export function citasAlDejarDeDarlas(citas: CitasPorVenir): string | null {
  return citas === null ? sinSaber() : cuantasQuedan(citas?.length ?? 0);
}
