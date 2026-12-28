"use server";

import { after } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { revalidatePath } from "@/lib/revalidate-session";
import { requireAdmin } from "@/lib/auth/require-admin";
import { requireAdminOrModerator } from "@/lib/auth/require-admin-or-moderator";
import { comprobarClaveDeSeguridad } from "@/lib/admin/clave-de-seguridad";
import { avisoDeSegundoFactor, exigirSegundoFactor } from "@/lib/admin/exigir-segundo-factor";
import {
  dismissReportSchema,
  dismissReportsForTargetSchema,
  markAuthorityNotifiedSchema,
  moderateReviewSchema,
  moderateTargetIdSchema,
  resolveReportSchema,
  type ReportTargetType,
} from "@vicino/shared";
import { enforce, writeRateLimit } from "@/lib/rate-limit";

type ErrorPostgrest = { code?: string; message?: string };
/** `yaResuelto`: alguien del equipo lo hizo antes de llegar aquí y no se cambió nada. */
type ResultadoModeracion = { error?: string; success?: boolean; yaResuelto?: true };

const NO_EXISTE = "El elemento no existe o ya fue procesado.";
const YA_RESUELTO = "Este reporte ya estaba cerrado.";
const YA_DENUNCIADO = "Esta denuncia ya estaba registrada. No se cambió nada.";

const MODERATION_TARGET: Record<ReportTargetType, string> = {
  listing: "product",
  review: "review",
  message: "message",
  user: "profile",
  community_post: "community_post",
  community_event: "community_event",
  community: "community",
  purchase_request: "purchase_request",
};

async function requireAdminSafe() {
  try {
    return await requireAdmin();
  } catch {
    return null;
  }
}

function mensajeErrorModeracion(
  error: ErrorPostgrest,
  accion: string,
  fallback: string,
): string {
  // Reglas del equipo, no fallos: quien modera no decide sobre lo suyo, y lo
  // reportado por seguridad infantil lo restaura y lo cierra un admin.
  if (error.message?.includes("contenido propio")) {
    return "No puedes moderar tu propio contenido. Pídeselo a otra persona del equipo.";
  }
  if (error.message?.includes("seguridad infantil")) {
    return "Se reportó por seguridad infantil: lo decide un admin.";
  }
  // Tampoco es un fallo: la publicación ya se eliminó y solo se conserva (20261223140000).
  if (error.message?.includes("community_posts_eliminada_oculta")) {
    return "Esta publicación ya se eliminó: se conserva oculta mientras se revisa el reporte y no se puede restaurar. Si lo desestimas, se borra del todo.";
  }

  Sentry.captureException(error, {
    tags: { action: accion },
    contexts: { supabase: { code: error.code } },
  });

  if (error.code === "42501" || error.message?.includes("forbidden")) {
    return "No autorizado";
  }
  if (error.code === "P0002" || error.message?.includes("no encontrado")) {
    return NO_EXISTE;
  }
  if (error.code === "22023") {
    return "Parámetros inválidos para esta acción de moderación.";
  }
  return fallback;
}

/** Lo que se contesta cuando la base no dejó decidir un reporte. */
function noSeDecidio(error: ErrorPostgrest, accion: string, fallback: string): ResultadoModeracion {
  if (error.code === "PT409") return { error: YA_RESUELTO, yaResuelto: true };
  return { error: mensajeErrorModeracion(error, accion, fallback) };
}

type Equipo = NonNullable<Awaited<ReturnType<typeof requireAdminOrModerator>>>;

/** El reporte ya quedó cerrado: que no salga un aviso se reporta, pero no cambia lo que se contesta. */
function noSeAviso(error: ErrorPostgrest): void {
  Sentry.captureException(error, {
    tags: { action: "avisar_a_quien_reporto" },
    contexts: { supabase: { code: error.code } },
  });
}

/**
 * Avisa en la campana a quien mandó cada reporte que se acaba de cerrar. No dice qué se decidió, sobre qué ni quién lo
 * revisó, y no abre nada (lib/notificaciones/destino.ts). Un reporte se cierra una sola vez (PT409), así que sale un
 * aviso por reporte. Los de seguridad infantil y los de una cuenta que ya no existe no llevan. Se manda con after(): quien
 * modera no lo espera.
 */
async function avisarAQuienReporto(
  supabase: Equipo["supabase"],
  cerrados: Array<{ reporter_id: string | null; reason: string }>,
): Promise<void> {
  const personas = cerrados.flatMap(({ reporter_id, reason }) =>
    reporter_id && reason !== "child_safety" ? [reporter_id] : [],
  );
  const avisos = await Promise.all(
    personas.map((persona) =>
      supabase.rpc("notify_user_as_staff", {
        p_user_id: persona,
        p_tipo: "reporte_revisado",
        p_titulo: "Ya revisamos tu reporte",
        p_mensaje: "Gracias por avisar.",
        p_data: {},
      }),
    ),
  );
  for (const { error } of avisos) if (error) noSeAviso(error);
}

async function avisarReporteCerrado(supabase: Equipo["supabase"], reportId: string): Promise<void> {
  const { data, error } = await supabase
    .from("reports")
    .select("reporter_id, reason")
    .eq("id", reportId)
    .maybeSingle();
  if (error) return noSeAviso(error);
  if (data) await avisarAQuienReporto(supabase, [data]);
}

/**
 * Lo que piden suspender o restaurar a una persona y registrar una denuncia, en
 * este orden: ser admin, el segundo factor y la clave de seguridad del panel.
 */
async function autorizarAccionDelicada(
  accion: string,
  claveDeSeguridad: string | undefined,
  sinRol: string,
) {
  const ctx = await requireAdminSafe();
  if (!ctx) return { ok: false as const, error: sinRol };
  const { supabase, user: admin } = ctx;

  const factor = await exigirSegundoFactor(supabase);
  if (!factor.ok) return factor;

  const clave = await comprobarClaveDeSeguridad(admin.id, claveDeSeguridad, { supabase, accion });
  if (!clave.ok) return clave;

  return { ok: true as const, supabase, admin };
}

export async function hideReview(reviewId: string) {
  const ctx = await requireAdminSafe();
  if (!ctx) return { error: "No autorizado" };
  const { supabase, user } = ctx;

  const rate = await enforce(writeRateLimit, `write:${user.id}`);
  if (!rate.ok) return { error: rate.error };

  const parsed = moderateReviewSchema.safeParse({ review_id: reviewId });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Reseña inválida" };
  }

  const { error } = await supabase.rpc("moderate_review", {
    p_review_id: parsed.data.review_id,
    p_visible: false,
    p_clear_reported: false,
  });
  if (error) {
    return {
      error: mensajeErrorModeracion(error, "hideReview", "No se pudo ocultar la reseña."),
    };
  }

  await revalidatePath("/admin/moderation");
  return { success: true };
}

export async function approveReview(reviewId: string) {
  const ctx = await requireAdminSafe();
  if (!ctx) return { error: "No autorizado" };
  const { supabase, user } = ctx;

  const rate = await enforce(writeRateLimit, `write:${user.id}`);
  if (!rate.ok) return { error: rate.error };

  const parsed = moderateReviewSchema.safeParse({ review_id: reviewId });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Reseña inválida" };
  }

  const { error } = await supabase.rpc("moderate_review", {
    p_review_id: parsed.data.review_id,
    p_visible: true,
    p_clear_reported: true,
  });
  if (error) {
    return {
      error: mensajeErrorModeracion(error, "approveReview", "No se pudo aprobar la reseña."),
    };
  }

  await revalidatePath("/admin/moderation");
  return { success: true };
}

// =============================================================================
// Acciones sobre tabla `reports` (RPCs atomicas con audit_log integrado)
// =============================================================================

export async function resolveReport(
  reportId: string,
  options: { hideTarget?: boolean; notes?: string } = {},
): Promise<ResultadoModeracion> {
  const ctx = await requireAdminOrModerator();
  if (!ctx) return { error: "No autorizado" };

  const rate = await enforce(writeRateLimit, `write:${ctx.user.id}`);
  if (!rate.ok) return { error: rate.error };

  const parsed = resolveReportSchema.safeParse({
    report_id: reportId,
    hide_target: options.hideTarget ?? false,
    notes: options.notes,
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Datos inválidos" };
  }

  // Ocultar una cuenta es suspenderla, y eso pide la clave: solo con suspendUser.
  if (parsed.data.hide_target) {
    const { data: reporte, error: errorLectura } = await ctx.supabase
      .from("reports")
      .select("target_type")
      .eq("id", parsed.data.report_id)
      .maybeSingle();
    if (errorLectura) {
      return {
        error: mensajeErrorModeracion(errorLectura, "resolveReport", "No se pudo resolver el reporte."),
      };
    }
    if (!reporte) return { error: NO_EXISTE };
    if (reporte.target_type === "user") {
      return { error: "Una cuenta se suspende con «Suspender autor», que pide la clave de seguridad." };
    }
  }

  const { error } = await ctx.supabase.rpc("moderate_resolve_report_atomic", {
    p_report_id: parsed.data.report_id,
    p_status: "resolved",
    p_hide_target: parsed.data.hide_target,
    p_notes: parsed.data.notes ?? "",
  });

  if (error) return noSeDecidio(error, "resolveReport", "No se pudo resolver el reporte.");

  after(() => avisarReporteCerrado(ctx.supabase, parsed.data.report_id));
  await revalidatePath("/admin/moderation");
  return { success: true };
}

export async function dismissReport(reportId: string, notes?: string): Promise<ResultadoModeracion> {
  const ctx = await requireAdminOrModerator();
  if (!ctx) return { error: "No autorizado" };

  const rate = await enforce(writeRateLimit, `write:${ctx.user.id}`);
  if (!rate.ok) return { error: rate.error };

  const parsed = dismissReportSchema.safeParse({
    report_id: reportId,
    notes,
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Datos inválidos" };
  }

  const { error } = await ctx.supabase.rpc("moderate_resolve_report_atomic", {
    p_report_id: parsed.data.report_id,
    p_status: "dismissed",
    p_hide_target: false,
    p_notes: parsed.data.notes ?? "",
  });

  if (error) return noSeDecidio(error, "dismissReport", "No se pudo desestimar el reporte.");

  after(() => avisarReporteCerrado(ctx.supabase, parsed.data.report_id));
  await revalidatePath("/admin/moderation");
  return { success: true };
}

/**
 * Devuelve a la vista lo que señala un reporte abierto y, con `desestimar`, lo cierra: las dos cosas o ninguna. Las
 * cuentas no pasan por aquí: restaurarlas pide la clave.
 */
export async function restoreReport(reportId: string, desestimar: boolean): Promise<ResultadoModeracion> {
  const ctx = await requireAdminOrModerator();
  if (!ctx) return { error: "No autorizado" };

  const rate = await enforce(writeRateLimit, `write:${ctx.user.id}`);
  if (!rate.ok) return { error: rate.error };

  const parsedId = moderateTargetIdSchema.safeParse(reportId);
  if (!parsedId.success) return { error: "Reporte inválido" };

  const { error } = await ctx.supabase.rpc("moderate_restore_report_atomic", {
    p_report_id: parsedId.data,
    p_dismiss: desestimar === true,
  });
  if (error) return noSeDecidio(error, "restoreReport", "No se pudo restaurar. Intenta de nuevo.");

  if (desestimar === true) after(() => avisarReporteCerrado(ctx.supabase, parsedId.data));
  await revalidatePath("/admin/moderation");
  return { success: true };
}

export async function dismissReportsForTarget(
  targetType: ReportTargetType,
  targetId: string,
) {
  const ctx = await requireAdminOrModerator();
  if (!ctx) return { error: "No autorizado" };

  const rate = await enforce(writeRateLimit, `write:${ctx.user.id}`);
  if (!rate.ok) return { error: rate.error };

  const parsed = dismissReportsForTargetSchema.safeParse({
    target_type: targetType,
    target_id: targetId,
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Datos inválidos" };
  }

  const { data: cuantos, error } = await ctx.supabase.rpc("moderate_dismiss_reports_for_target_atomic", {
    p_target_type: parsed.data.target_type,
    p_target_id: parsed.data.target_id,
  });

  if (error) {
    return {
      error: mensajeErrorModeracion(
        error,
        "dismissReportsForTarget",
        "No se pudieron desestimar los reportes.",
      ),
    };
  }

  // Los que se acaban de cerrar son los últimos que desestimó esta persona, tantos como dijo la base.
  if (cuantos) {
    after(async () => {
      const { data: cerrados, error: errorLectura } = await ctx.supabase
        .from("reports")
        .select("reporter_id, reason")
        .eq("target_type", parsed.data.target_type)
        .eq("target_id", parsed.data.target_id)
        .eq("status", "dismissed")
        .eq("reviewed_by", ctx.user.id)
        .order("reviewed_at", { ascending: false })
        .limit(cuantos);
      if (errorLectura) noSeAviso(errorLectura);
      else await avisarAQuienReporto(ctx.supabase, cerrados);
    });
  }

  await revalidatePath("/admin/moderation");
  return { success: true };
}

// =============================================================================
// Acciones de target (suspender/restaurar) — audit_log dentro del RPC
// =============================================================================

export async function suspendUser(userId: string, claveDeSeguridad?: string) {
  const permiso = await autorizarAccionDelicada(
    "suspend_user",
    claveDeSeguridad,
    "Solo admin puede suspender usuarios",
  );
  if (!permiso.ok) return { error: permiso.error };
  const { supabase, admin } = permiso;

  const rate = await enforce(writeRateLimit, `write:${admin.id}`);
  if (!rate.ok) return { error: rate.error };

  const parsedId = moderateTargetIdSchema.safeParse(userId);
  if (!parsedId.success) {
    return { error: parsedId.error.issues[0]?.message ?? "Usuario inválido" };
  }

  const { error } = await supabase.rpc("moderate_set_content_hidden", {
    p_target_type: "profile",
    p_target_id: parsedId.data,
    p_hidden: true,
  });

  if (error) {
    return {
      error:
        avisoDeSegundoFactor(error) ??
        mensajeErrorModeracion(error, "suspendUser", "No se pudo suspender al usuario."),
    };
  }

  await revalidatePath("/admin/moderation");
  return { success: true };
}

export async function unsuspendUser(userId: string, claveDeSeguridad?: string) {
  const permiso = await autorizarAccionDelicada(
    "unsuspend_user",
    claveDeSeguridad,
    "Solo admin puede restaurar usuarios",
  );
  if (!permiso.ok) return { error: permiso.error };
  const { supabase, admin } = permiso;

  const rate = await enforce(writeRateLimit, `write:${admin.id}`);
  if (!rate.ok) return { error: rate.error };

  const parsedId = moderateTargetIdSchema.safeParse(userId);
  if (!parsedId.success) {
    return { error: parsedId.error.issues[0]?.message ?? "Usuario inválido" };
  }

  const { error } = await supabase.rpc("moderate_set_content_hidden", {
    p_target_type: "profile",
    p_target_id: parsedId.data,
    p_hidden: false,
  });

  if (error) {
    return {
      error:
        avisoDeSegundoFactor(error) ??
        mensajeErrorModeracion(error, "unsuspendUser", "No se pudo restaurar al usuario."),
    };
  }

  await revalidatePath("/admin/moderation");
  return { success: true };
}

/**
 * Oculta o restaura un contenido por su id. Las cuentas no pasan por aqui:
 * suspender y restaurar personas es de admin y pide la clave.
 */
async function setContentHidden(
  // Una cuenta pide la clave, y una solicitud no se oculta: se cierra al resolver.
  targetType: Exclude<ReportTargetType, "user" | "purchase_request">,
  targetId: string,
  hidden: boolean,
  accion: string,
  fallback: string,
): Promise<ResultadoModeracion> {
  const ctx = await requireAdminOrModerator();
  if (!ctx) return { error: "No autorizado" };

  const rate = await enforce(writeRateLimit, `write:${ctx.user.id}`);
  if (!rate.ok) return { error: rate.error };

  const parsedId = moderateTargetIdSchema.safeParse(targetId);
  if (!parsedId.success) {
    return { error: parsedId.error.issues[0]?.message ?? "Contenido inválido" };
  }

  const { error } = await ctx.supabase.rpc("moderate_set_content_hidden", {
    p_target_type: MODERATION_TARGET[targetType],
    p_target_id: parsedId.data,
    p_hidden: hidden,
  });
  if (error) return { error: mensajeErrorModeracion(error, accion, fallback) };

  await revalidatePath("/admin/moderation");
  return { success: true };
}

export async function unhideListing(listingId: string): Promise<ResultadoModeracion> {
  return setContentHidden("listing", listingId, false, "unhideListing", "No se pudo restaurar el producto.");
}

export async function unhideReview(reviewId: string): Promise<ResultadoModeracion> {
  return setContentHidden("review", reviewId, false, "unhideReview", "No se pudo restaurar la reseña.");
}

export async function unhideMessage(messageId: string): Promise<ResultadoModeracion> {
  return setContentHidden("message", messageId, false, "unhideMessage", "No se pudo restaurar el mensaje.");
}

export async function hideCommunityPost(postId: string): Promise<ResultadoModeracion> {
  return setContentHidden("community_post", postId, true, "hideCommunityPost", "No se pudo ocultar la publicación.");
}

export async function unhideCommunityPost(postId: string): Promise<ResultadoModeracion> {
  return setContentHidden(
    "community_post",
    postId,
    false,
    "unhideCommunityPost",
    "No se pudo restaurar la publicación.",
  );
}

export async function unhideCommunityEvent(eventId: string): Promise<ResultadoModeracion> {
  return setContentHidden("community_event", eventId, false, "unhideCommunityEvent", "No se pudo restaurar el evento.");
}

export async function unhideCommunity(communityId: string): Promise<ResultadoModeracion> {
  return setContentHidden("community", communityId, false, "unhideCommunity", "No se pudo restaurar la comunidad.");
}

// =============================================================================
// CSAM / critical_reports
// =============================================================================

export async function markAuthorityNotified(
  criticalReportId: string,
  reference: string,
  notes?: string,
  claveDeSeguridad?: string,
): Promise<ResultadoModeracion> {
  const permiso = await autorizarAccionDelicada(
    "mark_authority_notified",
    claveDeSeguridad,
    "Solo admin",
  );
  if (!permiso.ok) return { error: permiso.error };
  const { supabase, admin } = permiso;

  const rate = await enforce(writeRateLimit, `write:${admin.id}`);
  if (!rate.ok) return { error: rate.error };

  const parsed = markAuthorityNotifiedSchema.safeParse({
    critical_report_id: criticalReportId,
    reference,
    notes,
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Datos inválidos" };
  }

  // La fila de audit_log es prueba legal de la notificación a la autoridad
  // mexicana competente (FGR / Policía Cibernética), con retención mínima de 5
  // años según docs/moderation-setup.md. La escribe la base en la misma
  // transacción que este UPDATE (20261221220500): se guardan los dos o ninguno.
  // Solo la primera vez: después, la base no deja cambiar ni la fecha ni el folio.
  const { data: guardados, error } = await supabase
    .from("critical_reports")
    .update({
      authority_notified_at: new Date().toISOString(),
      authority_notification_reference: parsed.data.reference,
      notes: parsed.data.notes ?? null,
    })
    .eq("id", parsed.data.critical_report_id)
    .is("authority_notified_at", null)
    .select("id");

  if (error) {
    return {
      error:
        avisoDeSegundoFactor(error) ??
        mensajeErrorModeracion(error, "markAuthorityNotified", "No se pudo registrar la denuncia."),
    };
  }

  // Sin fila no se guardó este aviso: otra persona del equipo lo registró antes, o no existe.
  if (guardados.length === 0) {
    const { data: anterior } = await supabase
      .from("critical_reports")
      .select("authority_notified_at")
      .eq("id", parsed.data.critical_report_id)
      .maybeSingle();
    return anterior?.authority_notified_at ? { error: YA_DENUNCIADO, yaResuelto: true } : { error: NO_EXISTE };
  }

  await revalidatePath("/admin/moderation/critical");
  return { success: true };
}
