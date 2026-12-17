import { z } from "zod";

export const RESULTADOS_DOMINIO = [
  "solicitudes_creadas",
  "ofertas_enviadas",
  "mensajes_enviados",
  "comunidad_posts",
  "comunidad_comentarios",
  "comunidad_miembros",
  "comunidad_invitaciones_creadas",
  "comunidad_invitaciones_canjeadas",
  "comunidad_eventos_creados",
  "comunidad_eventos_rsvps",
  "enlaces_externos",
  "citas_creadas",
  "resenas_enviadas",
] as const;

export type ResultadoDominio = (typeof RESULTADOS_DOMINIO)[number];

const total = z.number().int().nonnegative().nullable();

export const estadisticasDominioSchema = z.object({
  inicio: z.iso.date(),
  fin: z.iso.date(),
  filas: z.array(z.object({
    accion: z.enum(RESULTADOS_DOMINIO),
    total,
    personas: total,
  })).length(RESULTADOS_DOMINIO.length),
}).refine((dato) => dato.fin > dato.inicio);

export type EstadisticasDominio = z.infer<typeof estadisticasDominioSchema>;
