import { z } from "zod";

const corte = z.object({ inicio: z.iso.date(), fin: z.iso.date() });
const entero = z.number().int().nonnegative();

export const recorridoCompraSchema = z.discriminatedUnion("estado", [
  corte.extend({ estado: z.literal("disponible"), tocaron: entero.min(5), intencion: entero, chat: entero }),
  corte.extend({ estado: z.enum(["sin_medicion", "cobertura_parcial", "muestra_insuficiente"]) }),
]).refine((dato) => {
  if (dato.fin <= dato.inicio) return false;
  if (dato.estado !== "disponible") return true;
  const grupos = [dato.chat, dato.intencion - dato.chat, dato.tocaron - dato.intencion];
  return grupos.every((cantidad) => cantidad === 0 || cantidad >= 5);
});

export type RecorridoCompraPanel = z.infer<typeof recorridoCompraSchema> | { estado: "sin_medicion" | "error" };
