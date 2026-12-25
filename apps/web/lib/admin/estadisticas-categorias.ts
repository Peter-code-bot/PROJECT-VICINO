import { z } from "zod";

export const rankingsDeCategorias = {
  inicio: {
    titulo: "Categorías más exploradas en Inicio",
    detalle: "Sesiones que eligieron la categoría desde Inicio.",
    unidad: "sesiones",
  },
  buscadas: {
    titulo: "Categorías más buscadas",
    detalle: "Sesiones que abrieron resultados con la categoría seleccionada.",
    unidad: "sesiones",
  },
  solicitadas: {
    titulo: "Categorías más solicitadas",
    detalle: "Solicitudes creadas. Una solicitud puede figurar en varias categorías.",
    unidad: "solicitudes",
  },
  publicadas: {
    titulo: "Categorías con más publicaciones",
    detalle: "Altas confirmadas por su categoría principal al publicar.",
    unidad: "publicaciones",
  },
} as const;

const corte = z.discriminatedUnion("estado", [
  z.object({ estado: z.literal("sin_medicion") }),
  z.object({ estado: z.literal("recopilando"), inicio: z.iso.date() }),
  z.object({
    estado: z.literal("disponible"), inicio: z.iso.date(), fin: z.iso.date(),
    filas: z.array(z.object({
      categoria: z.string().min(1),
      slug: z.string().min(1),
      total: z.number().int().positive(),
    })).max(10),
  }),
]);

export const estadisticasCategoriasSchema = z.object({
  inicio: corte.optional(),
  buscadas: corte,
  solicitadas: corte,
  publicadas: corte,
});
export type EstadisticasCategorias = z.infer<typeof estadisticasCategoriasSchema>;
