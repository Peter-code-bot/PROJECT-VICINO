import { diaAnterior } from "../comunidades/eventos/hora-puebla";

/** Los días que atiende una publicación con citas: 1 es lunes y 7 es domingo. null son todos. */
export type DiasDeAtencion = readonly number[] | null;

export const DIAS_DE_LA_SEMANA = [
  { dia: 1, letra: "L", nombre: "lunes" },
  { dia: 2, letra: "M", nombre: "martes" },
  { dia: 3, letra: "M", nombre: "miércoles" },
  { dia: 4, letra: "J", nombre: "jueves" },
  { dia: 5, letra: "V", nombre: "viernes" },
  { dia: 6, letra: "S", nombre: "sábado" },
  { dia: 7, letra: "D", nombre: "domingo" },
] as const;

/** El nombre de la regla en la base: lo dice al rechazar una cita en un día que no se atiende. */
export const REGLA_DE_DIAS = "Citas en dias de atencion";

/** Las horas como están en la publicación, "09:00" o "09:00:00". null es la de siempre: de 9 a 18. */
export interface HorarioDeAtencion {
  empieza: string | null;
  termina: string | null;
}

const enMinutos = ({ empieza, termina }: HorarioDeAtencion) => ({
  empieza: (empieza ?? "09:00").slice(0, 5),
  termina: (termina ?? "18:00").slice(0, 5),
});

/** El día de la semana de "2026-12-27". La fecha ya es de Puebla: no pasa por ninguna zona horaria. */
export const diaDeLaSemana = (fecha: string): number => new Date(`${fecha}T00:00:00Z`).getUTCDay() || 7;

export const atiendeEl = (dias: DiasDeAtencion, fecha: string): boolean =>
  dias === null || dias.includes(diaDeLaSemana(fecha));

/**
 * De qué día es un turno. Si el horario pasa de medianoche, el de la madrugada es del día en que empezó la jornada:
 * quien atiende los viernes de 20:00 a 02:00 atiende la 1:00 del sábado. La base cuenta igual
 * (20261228000400_dias_de_atencion).
 */
export function diaDelTurno(fecha: string, hora: string, horario: HorarioDeAtencion): number {
  const { empieza, termina } = enMinutos(horario);
  const deMadrugada = termina < empieza && hora.slice(0, 5) < termina;
  return diaDeLaSemana(deMadrugada ? diaAnterior(fecha) : fecha);
}

/** De una hora a otra, "20:00" a "02:00" son 360. */
function minutosEntre(desde: string, hasta: string): number {
  const minutos = (hora: string) => Number(hora.slice(0, 2)) * 60 + Number(hora.slice(3, 5));
  return (minutos(hasta) - minutos(desde) + 24 * 60) % (24 * 60);
}

/** Si un turno empieza y termina dentro del horario, también del que pasa de medianoche. */
export function cabeEnElHorario(turno: { empieza: string; termina: string }, horario: HorarioDeAtencion): boolean {
  const { empieza, termina } = enMinutos(horario);
  return minutosEntre(empieza, turno.empieza) + minutosEntre(turno.empieza, turno.termina) <= minutosEntre(empieza, termina);
}

/** "1,2,5", como lo manda el formulario. null si no se entiende o no trae ningún día. */
export function diasDelFormulario(texto: string): { dias: number[] | null } | null {
  if (!/^[1-7](,[1-7])*$/.test(texto)) return null;
  const elegidos: number[] = DIAS_DE_LA_SEMANA.map(({ dia }) => dia).filter((dia) => texto.includes(String(dia)));
  return { dias: elegidos.length === DIAS_DE_LA_SEMANA.length ? null : elegidos };
}

/** "domingos"; «lunes» ya es plural. */
export function enPlural(dia: number): string {
  const nombre = DIAS_DE_LA_SEMANA[dia - 1]?.nombre ?? "";
  return nombre.endsWith("s") ? nombre : `${nombre}s`;
}

/** "lunes", "lunes y martes", "lunes, martes y jueves". */
export function enLista(partes: readonly string[]): string {
  if (partes.length < 2) return partes.join("");
  // «los lunes y martes, y de jueves a sábado»: la coma separa cuando una parte ya lleva su «y».
  const union = partes.some((parte) => parte.includes(" y ")) ? ", y " : " y ";
  return `${partes.slice(0, -1).join(", ")}${union}${partes[partes.length - 1]}`;
}

/** «de lunes a viernes y los domingos»: tres días seguidos o más se dicen de corrido. */
function diasEnPalabras(dias: DiasDeAtencion): string {
  if (dias === null) return "todos los días";
  const partes: string[] = [];
  let sueltos: number[] = [];
  const decirSueltos = () => {
    if (sueltos.length > 0) partes.push(`los ${enLista(sueltos.map(enPlural))}`);
    sueltos = [];
  };
  for (let i = 0; i < dias.length;) {
    let fin = i;
    while (dias[fin + 1] === dias[fin]! + 1) fin++;
    const tramo = dias.slice(i, fin + 1);
    if (tramo.length < 3) {
      sueltos.push(...tramo);
    } else {
      decirSueltos();
      partes.push(`de ${DIAS_DE_LA_SEMANA[dias[i]! - 1]?.nombre} a ${DIAS_DE_LA_SEMANA[dias[fin]! - 1]?.nombre}`);
    }
    i = fin + 1;
  }
  decirSueltos();
  return enLista(partes);
}

/**
 * Lo que dice la ficha: «Atiende de lunes a viernes, de 9 a 18 h». null si el horario está sin llenar, con la misma hora
 * de inicio y de fin: ahí no hay ninguna cita que dar.
 */
export function textoDeAtencion(dias: DiasDeAtencion, horario: HorarioDeAtencion): string | null {
  const { empieza, termina } = enMinutos(horario);
  if (empieza === termina) return null;
  const corta = (hora: string) => hora.replace(/^0/, "").replace(/:00$/, "");
  const fin = termina === "00:00" ? "24 h" : `${corta(termina)} h${termina < empieza ? " del día siguiente" : ""}`;
  return `Atiende ${diasEnPalabras(dias)}, de ${corta(empieza)} a ${fin}`;
}
