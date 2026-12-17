import { z } from "zod";

const zona = "America/Mexico_City";
const fechaLocal = new Intl.DateTimeFormat("en", {
  timeZone: zona,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const mes = new Intl.DateTimeFormat("es-MX", { month: "long", year: "numeric", timeZone: "UTC" });
const fechaCorta = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short", timeZone: "UTC" });
const fechaDeCorte = new Intl.DateTimeFormat("es-MX", { dateStyle: "medium", timeZone: "UTC" });
const cantidad = z.number().int().nonnegative();

export const presenciaSchema = z.discriminatedUnion("estado", [
  z.object({ estado: z.literal("disponible"), total: cantidad }),
  z.object({ estado: z.enum(["sin_medicion", "muestra_insuficiente"]) }),
]);
export type PresenciaPanel = z.infer<typeof presenciaSchema> | { estado: "desactivado" | "error" };

export const actividadSchema = z.object({
  dias: z.array(z.object({ dia: z.iso.date(), activos: cantidad.nullable(), visitas: cantidad.nullable() })).max(31),
  ayer: cantidad.nullable(),
});
export type ActividadPanel = z.infer<typeof actividadSchema>;
export type RangoActividad = "semanal" | "mensual";

export function fechaGrafica(fecha: string): Date {
  return new Date(`${fecha}T00:00:00Z`);
}

export function etiquetaCorte(inicio: string, finExclusivo: string): string {
  const ultimoDia = new Date(fechaGrafica(finExclusivo).getTime() - 1);
  return fechaDeCorte.formatRange(fechaGrafica(inicio), ultimoDia);
}

function sumarDias(fecha: Date, dias: number): Date {
  return new Date(Date.UTC(fecha.getUTCFullYear(), fecha.getUTCMonth(), fecha.getUTCDate() + dias));
}

function fechaIso(fecha: Date): string {
  return fecha.toISOString().slice(0, 10);
}

function hoyCdmx(ahora: Date): Date {
  const partes = fechaLocal.formatToParts(ahora);
  const parte = (tipo: string) => Number(partes.find(({ type }) => type === tipo)?.value);
  return new Date(Date.UTC(parte("year"), parte("month") - 1, parte("day")));
}

export function actividadPeriodo(vista: unknown, periodo: unknown, ahora = new Date()) {
  const rango: RangoActividad = vista === "mensual" ? "mensual" : "semanal";
  const desplazamiento = typeof periodo === "string" && /^[0-5]$/.test(periodo) ? Number(periodo) : 0;
  const hoy = hoyCdmx(ahora);
  const manana = sumarDias(hoy, 1);
  const lunes = sumarDias(hoy, -((hoy.getUTCDay() + 6) % 7));
  function fechasDelPeriodo(indice: number) {
    if (rango === "mensual") {
      const inicio = new Date(Date.UTC(hoy.getUTCFullYear(), hoy.getUTCMonth() - indice, 1));
      const fin = indice === 0 ? manana : new Date(Date.UTC(inicio.getUTCFullYear(), inicio.getUTCMonth() + 1, 1));
      return { inicio: fechaIso(inicio), fin: fechaIso(fin), etiqueta: mes.format(inicio) };
    }
    const inicio = sumarDias(lunes, -7 * (indice + 1));
    const fin = sumarDias(inicio, 7);
    const ultimoDia = sumarDias(inicio, 6);
    const anio = inicio.getUTCFullYear() === hoy.getUTCFullYear() ? "" : ` ${inicio.getUTCFullYear()}`;
    return { inicio: fechaIso(inicio), fin: fechaIso(fin), etiqueta: `${fechaCorta.format(inicio)} – ${fechaCorta.format(ultimoDia)}${anio}` };
  }

  return {
    ...fechasDelPeriodo(desplazamiento),
    rango,
    desplazamiento,
    opciones: Array.from({ length: 6 }, (_, indice) => fechasDelPeriodo(indice).etiqueta),
    parcial: rango === "mensual" && desplazamiento === 0,
  };
}

export type PeriodoActividad = ReturnType<typeof actividadPeriodo>;
