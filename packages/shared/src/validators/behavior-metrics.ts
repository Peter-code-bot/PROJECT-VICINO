import { z } from "zod";

export const metricStateSchema = z.enum(["completo", "parcial", "sin_medicion", "muestra_insuficiente", "error"]);
export const behaviorSurfaceSchema = z.enum(["inicio", "buscar", "categoria", "favoritos", "vendedor", "detalle", "compartido"]);
export const behaviorEventSchema = z.object({
  p_evento: z.enum(["explore_impression", "listing_open"]),
  p_publicacion_id: z.string().uuid(),
  p_superficie: behaviorSurfaceSchema,
  p_evento_id: z.string().uuid(),
  p_sesion_id: z.string().uuid(),
  p_exposicion_id: z.string().uuid().nullable().optional(),
  p_version: z.literal(1),
}).strict();

// Suppression is a server decision. Fail closed if a response exposes numbers
// on a suppressed/unmeasured cell, or only half of a ratio.
export const metricCellSchema = z.object({
  estado: metricStateSchema,
  valor: z.number().finite().nonnegative().optional(),
  numerador: z.number().finite().nonnegative().optional(),
  denominador: z.number().finite().nonnegative().optional(),
}).strict().superRefine((cell, context) => {
  const hasNumbers = cell.valor !== undefined || cell.numerador !== undefined || cell.denominador !== undefined;
  if (cell.estado !== "completo" && hasNumbers) context.addIssue({ code: "custom", message: "Celda no publicable" });
  if ((cell.numerador === undefined) !== (cell.denominador === undefined)) context.addIssue({ code: "custom", message: "Tasa incompleta" });
  if (cell.numerador !== undefined && cell.denominador !== undefined && (cell.denominador === 0 || cell.numerador > cell.denominador)) context.addIssue({ code: "custom", message: "Denominador inválido" });
  if (cell.numerador !== undefined && cell.denominador !== undefined) {
    const n = cell.numerador, d = cell.denominador;
    if (d < 5 || (n > 0 && n < 5) || (d - n > 0 && d - n < 5)) context.addIssue({ code: "custom", message: "Tasa insuficiente" });
    if (cell.valor !== undefined && Math.abs(cell.valor - n / d) > 0.000001) context.addIssue({ code: "custom", message: "Tasa incoherente" });
  }
});

const protectedCellSchema = metricCellSchema.superRefine((cell, context) => {
  if (cell.numerador === undefined && cell.valor !== undefined && cell.valor > 0 && cell.valor < 5) context.addIssue({ code: "custom", message: "Conteo insuficiente" });
});

export type MetricCell = z.infer<typeof metricCellSchema>;
export type BehaviorSurface = z.infer<typeof behaviorSurfaceSchema>;
export type BehaviorEvent = z.infer<typeof behaviorEventSchema>;

const periodSchema = z.object({ dias: z.union([z.literal(7), z.literal(30)]), inicio: z.string().datetime({ offset: true }), fin: z.string().datetime({ offset: true }), zona: z.literal("America/Mexico_City") }).strict();
const summarySchema = z.object({
  impresiones: protectedCellSchema, ctr_explorar: protectedCellSchema, conversion_ficha_contacto: protectedCellSchema,
  aperturas: protectedCellSchema, visitantes: protectedCellSchema, contactos: protectedCellSchema,
  respuestas: protectedCellSchema, ventas: metricCellSchema, unidades: metricCellSchema,
  favoritos_nuevos: protectedCellSchema,
}).strict();
const listingSchema = summarySchema.extend({ id: z.string().uuid(), tipo: z.enum(["producto", "servicio"]), titulo: z.string().max(300) });
const funnelSchema = z.object({
  estado: metricStateSchema, unidad: z.literal("pareja_cuenta_publicacion"), ventana_horas: z.literal(168),
  periodo: periodSchema.optional(),
  etapas: z.object({ impresiones: protectedCellSchema, aperturas: protectedCellSchema, contactos: protectedCellSchema, respuestas: protectedCellSchema, ventas: protectedCellSchema }).strict(),
}).strict();
const cohortSchema = z.object({ dia: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), estado: metricStateSchema, numerador: z.number().nonnegative().optional(), denominador: z.number().positive().optional(), tasa: z.number().min(0).max(1).optional() }).strict().superRefine((cell, ctx) => {
  if (cell.estado !== "completo" && (cell.numerador !== undefined || cell.denominador !== undefined || cell.tasa !== undefined)) ctx.addIssue({ code: "custom", message: "Cohorte no publicable" });
  if (cell.estado === "completo") {
    const n = cell.numerador, d = cell.denominador;
    if (n === undefined || d === undefined || d < 5 || n > d || (n > 0 && n < 5) || (d - n > 0 && d - n < 5)) ctx.addIssue({ code: "custom", message: "Cohorte insuficiente" });
    if (n !== undefined && d !== undefined && cell.tasa !== undefined && Math.abs(cell.tasa - n / d) > 0.000001) ctx.addIssue({ code: "custom", message: "Tasa incoherente" });
  }
});
const channelSchema = z.object({ canal: z.string().max(40), medio: z.string().max(40), estado: metricStateSchema, valor: z.number().nonnegative().optional() }).strict().superRefine((cell, ctx) => {
  if (cell.estado !== "completo" && cell.valor !== undefined || cell.valor !== undefined && cell.valor > 0 && cell.valor < 5) ctx.addIssue({ code: "custom", message: "Canal no publicable" });
});
export const behaviorReportSchema = z.object({
  version: z.literal(1), estado: metricStateSchema, corte: z.string().datetime({ offset: true }),
  inicio_cobertura: z.string().datetime({ offset: true }).nullable(), periodo: periodSchema,
  periodo_operativo: periodSchema.optional(),
  captura_habilitada: z.boolean(), panel_habilitado: z.boolean(), resumen: summarySchema,
  publicaciones: z.array(listingSchema).max(500), embudo: funnelSchema,
  activos_por_accion: protectedCellSchema.optional(), visitas_autenticadas: protectedCellSchema.optional(), vendedores_con_rol: protectedCellSchema.optional(),
  retencion_d7: z.object({ estado: metricStateSchema, cohortes: z.array(cohortSchema).max(31) }).strict().optional(),
  origen_registros: z.object({ estado: metricStateSchema, canales: z.array(channelSchema).max(100) }).strict().optional(),
}).strict();
export type BehaviorReport = z.infer<typeof behaviorReportSchema>;
