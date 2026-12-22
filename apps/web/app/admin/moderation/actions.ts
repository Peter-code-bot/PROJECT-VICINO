"use server";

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
type ResultadoModeracion = { error?: string; success?: boolean };

const MODERATION_TARGET: Record<ReportTargetType, string> = {
  listing: "product",
  review: "review",
  message: "message",
  user: "profile",
  community_post: "community_post",
  community_event: "community_event",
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
  // Una regla del equipo, no un fallo: quien modera no decide sobre lo suyo.
  if (error.message?.includes("contenido propio")) {
    return "No puedes moderar tu propio contenido. Pídeselo a otra persona del equipo.";
  }

  Sentry.captureException(error, {
    tags: { action: accion },
    contexts: { supabase: { code: error.code } },
  });

  if (error.code === "42501" || error.message?.includes("forbidden")) {
    return "No autorizado";
  }
  if (error.code === "P0002" || error.message?.includes("no encontrado")) {
    return "El elemento no existe o ya fue procesado.";
  }
  if (error.code === "22023") {
    return "Parámetros inválidos para esta acción de moderación.";
  }
  return fallback;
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
  options: { hideTarget?: boolean; notes?: string; claveDeSeguridad?: string } = {},
) {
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

  // Ocultar a una persona es suspenderla: pide lo mismo que suspendUser. De qué
  // es el reporte lo dice la base; si no existe, contesta el RPC.
  if (parsed.data.hide_target) {
    const { data: reporte, error: errorDeLectura } = await ctx.supabase
      .from("reports")
      .select("target_type")
      .eq("id", parsed.data.report_id)
      .maybeSingle();
    if (errorDeLectura) {
      return {
        error: mensajeErrorModeracion(
          errorDeLectura,
          "resolveReport",
          "No se pudo resolver el reporte.",
        ),
      };
    }
    if (reporte?.target_type === "user") {
      const permiso = await autorizarAccionDelicada(
        "suspend_user",
        options.claveDeSeguridad,
        "Solo admin puede suspender usuarios",
      );
      if (!permiso.ok) return { error: permiso.error };
    }
  }

  const { error } = await ctx.supabase.rpc("moderate_resolve_report_atomic", {
    p_report_id: parsed.data.report_id,
    p_status: "resolved",
    p_hide_target: parsed.data.hide_target,
    p_notes: parsed.data.notes ?? "",
  });

  if (error) {
    return {
      error:
        avisoDeSegundoFactor(error) ??
        mensajeErrorModeracion(error, "resolveReport", "No se pudo resolver el reporte."),
    };
  }

  await revalidatePath("/admin/moderation");
  return { success: true };
}

export async function dismissReport(reportId: string, notes?: string) {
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

  if (error) {
    return {
      error: mensajeErrorModeracion(error, "dismissReport", "No se pudo desestimar el reporte."),
    };
  }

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

  const { error } = await ctx.supabase.rpc("moderate_dismiss_reports_for_target_atomic", {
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
  targetType: Exclude<ReportTargetType, "user">,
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

// =============================================================================
// CSAM / critical_reports
// =============================================================================

export async function markAuthorityNotified(
  criticalReportId: string,
  reference: string,
  notes?: string,
  claveDeSeguridad?: string,
) {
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

  const notifiedAt = new Date().toISOString();
  const { error } = await supabase
    .from("critical_reports")
    .update({
      authority_notified_at: notifiedAt,
      authority_notification_reference: parsed.data.reference,
      notes: parsed.data.notes ?? null,
    })
    .eq("id", parsed.data.critical_report_id);

  if (error) {
    return {
      error:
        avisoDeSegundoFactor(error) ??
        mensajeErrorModeracion(error, "markAuthorityNotified", "No se pudo registrar la denuncia."),
    };
  }

  // CRÍTICO: este audit log es prueba legal de la notificación a autoridad
  // mexicana competente (FGR / Policía Cibernética). Retención mínima 5 años
  // según docs/moderation-setup.md.
  const { error: auditError } = await supabase.from("audit_log").insert({
    actor_id: admin.id,
    action: "notify_authority",
    target_type: "critical_report",
    target_id: parsed.data.critical_report_id,
    metadata: {
      authority_reference: parsed.data.reference,
      notes: parsed.data.notes ?? null,
      notified_at: notifiedAt,
    },
  });
  if (auditError) {
    Sentry.captureException(auditError, {
      tags: { action: "markAuthorityNotified", step: "audit_log" },
      contexts: { supabase: { code: auditError.code } },
    });
  }

  await revalidatePath("/admin/moderation/critical");
  return { success: true };
}
