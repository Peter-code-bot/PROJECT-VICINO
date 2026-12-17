import { z } from "zod";

const cohorte = z.object({ inicio: z.iso.date(), fin: z.iso.date() });

export const respuestaConsultasSchema = z.discriminatedUnion("estado", [
  cohorte.extend({
    estado: z.literal("disponible"),
    consultas: z.number().int().min(5),
    respondidas: z.number().int().nonnegative(),
    mediana_minutos: z.number().int().nonnegative().nullable(),
  }),
  cohorte.extend({ estado: z.enum(["sin_medicion", "muestra_insuficiente"]) }),
]).refine((dato) => {
  if (dato.fin <= dato.inicio) return false;
  if (dato.estado !== "disponible") return true;
  if (dato.respondidas > dato.consultas) return false;
  const sinRespuesta = dato.consultas - dato.respondidas;
  return (dato.respondidas === 0 || dato.respondidas >= 5) && (sinRespuesta === 0 || sinRespuesta >= 5);
});

export type RespuestaConsultasPanel = z.infer<typeof respuestaConsultasSchema> | { estado: "sin_medicion" | "error" };
