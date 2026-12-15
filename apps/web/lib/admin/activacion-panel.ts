import { z } from "zod";

const cohorte = z.object({ inicio: z.iso.date(), fin: z.iso.date() });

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
