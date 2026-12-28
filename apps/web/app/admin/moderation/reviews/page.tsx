import { publicProfileName } from "@vicino/shared";
import Link from "next/link";
import * as Sentry from "@sentry/nextjs";
import { ArrowLeft } from "lucide-react";
import { requireAdminOrModeratorPage } from "@/lib/auth/require-admin-or-moderator-page";
import { formatDate, REPORT_REASON_LABELS, type ReportReason } from "@vicino/shared";
import { RatingStars } from "@/components/shared/rating-stars";
import { AvisoDeFallo } from "@/components/admin/aviso-de-fallo";
import { FotosDeResena, fotosNuestras } from "@/components/shared/fotos-de-resena";
import { ReportRowActions } from "../report-row-actions";
import { nombreDeReportero, reporterosPorId } from "@/lib/admin/reporteros";
import { reportadosPorSeguridadInfantil } from "@/lib/admin/seguridad-infantil";

export const metadata = { title: "Admin — Reseñas reportadas" };

export default async function ReviewsModerationPage() {
  const { supabase, isAdmin } = await requireAdminOrModeratorPage();

  // Sin embed de reporter: ver lib/admin/reporteros.ts (la FK va a auth.users
  // y `profiles!reporter_id` respondia 400, que se leia como "sin reportes").
  const { data: reports, error: errorReports } = await supabase
    .from("reports")
    .select("id, reason, description, status, created_at, target_id, reporter_id")
    .eq("target_type", "review")
    .in("status", ["pending", "reviewed"])
    .order("created_at", { ascending: false });
  if (errorReports) {
    Sentry.captureException(errorReports, { tags: { action: "reports@reviews" } });
  }

  const reporterById = await reporterosPorId(supabase, (reports ?? []).map((r) => r.reporter_id));
  // Hidratar info de cada review reportada
  const targetIds = (reports ?? []).map((r) => r.target_id);
  const deSeguridadInfantil = await reportadosPorSeguridadInfantil("review", targetIds);
  const { data: reviews, error: errorReviews } = targetIds.length > 0
    ? await supabase
        .from("reviews")
        .select(`
          id, rating, comentario, fotos, is_hidden, visible, created_at,
          reviewer:profiles!reviewer_id(nombre, user_id, es_vendedor, seller_type, nombre_negocio),
          reviewed:profiles!reviewed_id(nombre, user_id, es_vendedor, seller_type, nombre_negocio)
        `)
        .in("id", targetIds)
    : { data: [], error: null };
  if (errorReviews) {
    Sentry.captureException(errorReviews, { tags: { action: "reviews@moderation" } });
  }

  const reviewById = new Map(
    (reviews ?? []).map((r) => [r.id, r])
  );

  return (
    <div className="space-y-4">
      <Link
        href="/admin/moderation"
        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="w-4 h-4" /> Volver
      </Link>
      <h1 className="text-xl font-bold">Reseñas reportadas</h1>

      {errorReports ? (
        <AvisoDeFallo>No se pudieron cargar los reportes</AvisoDeFallo>
      ) : !reports || reports.length === 0 ? (
        <div className="text-center py-12 space-y-2">
          <p className="text-4xl">✅</p>
          <p className="font-medium">Sin reseñas reportadas pendientes</p>
        </div>
      ) : (
        <div className="space-y-3">
          {reports.map((rep) => {
            const review = reviewById.get(rep.target_id);
            const reviewer = review && (Array.isArray(review.reviewer) ? review.reviewer[0] : review.reviewer);
            const reviewed = review && (Array.isArray(review.reviewed) ? review.reviewed[0] : review.reviewed);
            return (
              <div key={rep.id} className="rounded-lg border p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-muted-foreground">
                    Reportado por {nombreDeReportero(reporterById, rep.reporter_id)} · {formatDate(rep.created_at)}
                  </span>
                  <span className="text-xs px-2 py-0.5 rounded-full bg-warning/10 text-foreground">
                    {REPORT_REASON_LABELS[rep.reason as ReportReason] ?? rep.reason}
                  </span>
                </div>

                {rep.description && (
                  <p className="text-xs italic text-muted-foreground">&ldquo;{rep.description}&rdquo;</p>
                )}

                {review ? (
                  <div className="rounded-md bg-muted/40 p-3 space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium">
                        {publicProfileName(reviewer, "?")} → {publicProfileName(reviewed, "?")}
                      </span>
                      <RatingStars rating={review.rating} size="sm" />
                    </div>
                    {review.comentario && <p className="text-sm">{review.comentario}</p>}
                    {isAdmin || !deSeguridadInfantil.has(rep.target_id) ? (
                      <FotosDeResena fotos={review.fotos} />
                    ) : fotosNuestras(review.fotos).length > 0 && (
                      <p className="text-xs italic text-muted-foreground">
                        Trae fotos que no se muestran aquí:{" "}
                        {deSeguridadInfantil.get(rep.target_id) === "sin_comprobar"
                          ? "no se pudo comprobar si solo las ve un admin."
                          : "lo que se reportó por seguridad infantil solo lo ve un admin."}
                      </p>
                    )}
                    <span
                      className={`inline-block text-xs px-2 py-0.5 rounded-full ${review.is_hidden ? "bg-red-50 text-red-500" : "bg-green-50 text-green-600"}`}
                    >
                      {review.is_hidden ? "Oculta" : "Visible"}
                    </span>
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground italic">
                    {errorReviews
                      ? "No se pudo leer la reseña. Recarga la página en un momento."
                      : "Reseña no encontrada (puede haber sido eliminada)"}
                  </p>
                )}

                {/* Sin leerla no se sabe si ya está oculta: nada que decidir todavía. */}
                {!errorReviews && (
                  <ReportRowActions
                    reportId={rep.id}
                    targetType="review"
                    targetId={rep.target_id}
                    targetHidden={review?.is_hidden ?? false}
                    isAdmin={isAdmin}
                    seguridadInfantil={deSeguridadInfantil.get(rep.target_id) ?? false}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
