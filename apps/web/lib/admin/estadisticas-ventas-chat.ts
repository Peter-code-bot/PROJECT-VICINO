import { z } from "zod";
import type { ResultadoVentaChat } from "./estadisticas-catalogo";

const total = z.number().int().nonnegative().nullable();
const acciones = ["solicitadas", "comprador", "vendedor", "completadas", "canceladas"] as const satisfies readonly ResultadoVentaChat[];

export const estadisticasVentasChatSchema = z.object({
  inicio: z.iso.date(),
  fin: z.iso.date(),
  filas: z.array(z.object({ accion: z.enum(acciones), total, personas: total })).length(acciones.length),
});

export type EstadisticasVentasChat = z.infer<typeof estadisticasVentasChatSchema>;
