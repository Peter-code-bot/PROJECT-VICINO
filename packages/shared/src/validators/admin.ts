import { z } from "zod";
import { REPORT_TARGET_TYPES } from "./moderation";

const roleEnum = z.enum(["admin", "moderator", "user"]);

export const assignRoleSchema = z.object({
  user_id: z.string().uuid(),
  role: roleEnum,
});

export const removeRoleSchema = z.object({
  user_id: z.string().uuid(),
  role: roleEnum,
});

export const moderateReviewSchema = z.object({
  review_id: z.string().uuid(),
});

export const moderateTargetIdSchema = z.string().uuid("ID inválido");

export const resolveReportSchema = z.object({
  report_id: z.string().uuid("ID de reporte inválido"),
  hide_target: z.boolean().optional().default(false),
  notes: z.string().trim().max(1000, "Las notas no pueden superar 1000 caracteres").optional(),
});

export const dismissReportSchema = z.object({
  report_id: z.string().uuid("ID de reporte inválido"),
  notes: z.string().trim().max(1000, "Las notas no pueden superar 1000 caracteres").optional(),
});

export const dismissReportsForTargetSchema = z.object({
  target_type: z.enum(REPORT_TARGET_TYPES),
  target_id: z.string().uuid("ID de contenido inválido"),
});

export const markAuthorityNotifiedSchema = z.object({
  critical_report_id: z.string().uuid("ID de reporte crítico inválido"),
  reference: z
    .string()
    .trim()
    .min(2, "Ingresa el folio o expediente de la autoridad.")
    .max(200, "El folio no puede superar 200 caracteres."),
  notes: z.string().trim().max(2000, "Las notas no pueden superar 2000 caracteres").optional(),
});

const FALTAN_LAS_FOTOS = "Faltan las fotos de la solicitud. Recarga la página.";
const FALTAN_LOS_DATOS = "Faltan datos de la solicitud. Recarga la página.";
const DATO_DEMASIADO_LARGO =
  "Esa solicitud trae un dato demasiado largo y no se puede decidir desde aquí. Hay que corregirla en la base.";

/**
 * El tope que la base pone a cada texto de una solicitud pendiente (20261228000600). Allá
 * son bytes y aquí letras, que nunca son más: lo que la base guarda se puede decidir.
 */
const LARGO_MAXIMO = 2048;

/** Un texto tal como está guardado en la solicitud; null si no lo trae. */
const textoGuardado = (siFalta: string) =>
  z.string(siFalta).max(LARGO_MAXIMO, DATO_DEMASIADO_LARGO).nullable();

const fotoMostradaSchema = z.object(
  {
    ruta: textoGuardado(FALTAN_LAS_FOTOS),
    /** updated_at del archivo en Storage; null si no se pudo enseñar o comprobar. */
    version: z.iso.datetime({ offset: true, error: FALTAN_LAS_FOTOS }).nullable(),
  },
  FALTAN_LAS_FOTOS,
);

/**
 * Lo que el panel enseñó de una verificación: las tres fotos, el tipo de documento y la
 * universidad. La base lo compara antes de decidir.
 */
const fotosMostradasSchema = z.object(
  {
    selfie: fotoMostradaSchema,
    frente: fotoMostradaSchema,
    reverso: fotoMostradaSchema,
    tipo: textoGuardado(FALTAN_LOS_DATOS),
    universidad: textoGuardado(FALTAN_LOS_DATOS),
  },
  FALTAN_LAS_FOTOS,
);

export const approveVerificationSchema = z.object({
  verification_id: z.string().uuid(),
  user_id: z.string().uuid(),
  fotos: fotosMostradasSchema,
});

export const rejectVerificationSchema = z.object({
  verification_id: z.string().uuid(),
  note: z.string().max(1000).default(""),
  fotos: fotosMostradasSchema,
});

export const disputeDecisionEnum = z.enum([
  "resolved_buyer",
  "resolved_seller",
  "closed",
]);

export const resolveDisputeSchema = z
  .object({
    dispute_id: z.string().uuid(),
    decision: disputeDecisionEnum,
    nota: z.string().trim().max(2000).default(""),
  })
  .refine((d) => d.decision === "closed" || d.nota.length >= 10, {
    path: ["nota"],
    message: "La nota es obligatoria (al menos 10 caracteres) al resolver a favor de una parte",
  });

export type DisputeDecision = z.infer<typeof disputeDecisionEnum>;

export type AssignRoleInput = z.infer<typeof assignRoleSchema>;
export type RemoveRoleInput = z.infer<typeof removeRoleSchema>;
export type ModerateReviewInput = z.infer<typeof moderateReviewSchema>;
export type ResolveReportInput = z.infer<typeof resolveReportSchema>;
export type DismissReportInput = z.infer<typeof dismissReportSchema>;
export type DismissReportsForTargetInput = z.infer<typeof dismissReportsForTargetSchema>;
export type MarkAuthorityNotifiedInput = z.infer<typeof markAuthorityNotifiedSchema>;
export type FotosMostradas = z.infer<typeof fotosMostradasSchema>;
export type ApproveVerificationInput = z.infer<typeof approveVerificationSchema>;
export type RejectVerificationInput = z.infer<typeof rejectVerificationSchema>;
export type ResolveDisputeInput = z.infer<typeof resolveDisputeSchema>;
