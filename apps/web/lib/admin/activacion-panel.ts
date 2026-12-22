import { z } from "zod";

// Certificación automática de los días (20261221210000). Es opcional: sin esa
// migración la respuesta no la trae, y si llega ilegible se omite para no
// tirar el dato principal de la tarjeta.
const certificacion = z.object({
  hasta: z.iso.date().optional(),
  pendientes: z.number().int().nonnegative(),
  desde: z.iso.date().optional(),
  motivos: z.array(z.string()),
}).optional().catch(undefined);

const cohorte = z.object({ inicio: z.iso.date(), fin: z.iso.date(), certificacion });

export const activacionSchema = z.discriminatedUnion("estado", [
  cohorte.extend({
    estado: z.literal("disponible"),
    altas: z.number().int().min(5),
    activadas: z.number().int().nonnegative(),
  }),
  cohorte.extend({ estado: z.enum(["sin_medicion", "cobertura_parcial", "muestra_insuficiente"]) }),
]).refine((dato) => {
  if (dato.fin <= dato.inicio) return false;
  if (dato.estado !== "disponible") return true;
  const restantes = dato.altas - dato.activadas;
  return (dato.activadas === 0 || dato.activadas >= 5) && (restantes === 0 || restantes >= 5);
});

export type ActivacionPanel = z.infer<typeof activacionSchema> | { estado: "sin_medicion" | "error" };
export type CertificacionActivacion = z.infer<typeof certificacion>;

/** Motivos de actividad_panel_privada.activacion_revisar_dia(), en palabras. */
const MOTIVOS: Readonly<Record<string, string>> = {
  registro_apagado: "el registro de publicaciones está apagado",
  altas_sin_perfil: "hay altas sin perfil",
  publicaciones_sin_registro: "hay publicaciones sin registrar",
  avisos_sin_marca: "hay avisos de cita sin marcar",
};
const diaYMes = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "long", timeZone: "UTC" });
const lista = new Intl.ListFormat("es-MX", { type: "conjunction" });
const enPalabras = (dia: string) => diaYMes.format(new Date(`${dia}T00:00:00Z`));

/** Lo que la tarjeta dice de los días certificados; null si aún no hay nada que decir. */
export function textoCertificacion(dato: CertificacionActivacion): string | null {
  if (!dato) return null;
  if (dato.pendientes === 0) {
    return dato.hasta ? `Captura comprobada hasta el ${enPalabras(dato.hasta)}.` : null;
  }
  const dias = `${dato.pendientes} ${dato.pendientes === 1 ? "día" : "días"}`;
  const motivo = dato.motivos.length === 0 ? "la revisión automática no ha corrido"
    : lista.format(dato.motivos.map((codigo) => MOTIVOS[codigo] ?? codigo));
  const desde = dato.desde ? `, desde el ${enPalabras(dato.desde)}` : "";
  return `Falta comprobar ${dias}${desde}: ${motivo}.`;
}
