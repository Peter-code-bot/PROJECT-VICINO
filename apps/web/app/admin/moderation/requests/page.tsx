import type { Metadata } from "next";
import Link from "next/link";
import * as Sentry from "@sentry/nextjs";
import { ArrowLeft, ExternalLink } from "lucide-react";
import { formatDate, publicProfileName, REPORT_REASON_LABELS, type ReportReason } from "@vicino/shared";
import { AvisoDeFallo } from "@/components/admin/aviso-de-fallo";
import { nombreDeReportero, reporterosPorId } from "@/lib/admin/reporteros";
import { reportadosPorSeguridadInfantil } from "@/lib/admin/seguridad-infantil";
import { esPiezaInterna } from "@/lib/auth/destino-seguro";
import { requireAdminOrModeratorPage } from "@/lib/auth/require-admin-or-moderator-page";
import { createAdminClient } from "@/lib/supabase/admin";
import { ReportRowActions } from "../report-row-actions";

export const metadata: Metadata = { title: "Admin — Solicitudes reportadas" };

const COMO_ESTA = { open: "Abierta", closed: "Cerrada", expired: "Vencida" } as const;

/**
 * Las solicitudes reportadas, también las ya cerradas: la sesión de quien modera
 * solo lee las abiertas. Por eso va con el cliente de servidor: llamar SOLO después
 * de comprobar el rol. La zona no se pide: para decidir basta con lo que la gente lee.
 */
async function leerReportadas(ids: string[]) {
  if (ids.length === 0) return { solicitudes: [], error: null };
  const { data, error } = await createAdminClient()
    .from("purchase_requests")
    .select(`
      id, title, description, image_url, status,
      pide:profiles!buyer_id(nombre, user_id, es_vendedor, seller_type, nombre_negocio)
    `)
    .in("id", ids);
  return { solicitudes: data ?? [], error };
}

/** Solicitudes con reportes vivos. */
export default async function RequestsModerationPage() {
  const { supabase, isAdmin } = await requireAdminOrModeratorPage();

  // Sin embed de reporter: ver lib/admin/reporteros.ts (la FK va a auth.users).
  const { data: reports, error: errorReports } = await supabase
    .from("reports")
    .select("id, reason, description, status, created_at, target_id, reporter_id")
    .eq("target_type", "purchase_request")
    .in("status", ["pending", "reviewed"])
    .order("created_at", { ascending: false });
  if (errorReports) {
    Sentry.captureException(errorReports, { tags: { action: "reports@requests" } });
  }

  const reporterById = await reporterosPorId(supabase, (reports ?? []).map((r) => r.reporter_id));
  const targetIds = [...new Set((reports ?? []).map((r) => r.target_id))];
  const { solicitudes, error: errorLectura } = await leerReportadas(targetIds);
  if (errorLectura) {
    Sentry.captureException(errorLectura, { tags: { action: "purchase_requests@moderation" } });
  }
  const porId = new Map(solicitudes.map((una) => [una.id, una]));
  const deSeguridadInfantil = await reportadosPorSeguridadInfantil("purchase_request", targetIds);

  return (
    <div className="space-y-4 flex flex-col flex-1 h-full">
      <Link
        href="/admin/moderation"
        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="w-4 h-4" /> Volver
      </Link>
      <h1 className="text-xl font-bold">Solicitudes reportadas</h1>
      <p className="text-xs text-muted-foreground">
        Una solicitud no se oculta: se cierra. Sale de las listas y ya nadie puede ofertar en ella; la siguen viendo quien
        la hizo y quien ofertó, y no se puede volver a abrir. Nunca se cierra sola por sus reportes.
      </p>

      {errorReports ? (
        <AvisoDeFallo>No se pudieron cargar los reportes</AvisoDeFallo>
      ) : !reports || reports.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center text-center py-12 space-y-2">
          <p className="text-4xl">✅</p>
          <p className="font-medium">Sin solicitudes reportadas pendientes</p>
        </div>
      ) : (
        <div className="space-y-3">
          {reports.map((rep) => {
            const una = porId.get(rep.target_id);
            return (
              <div key={rep.id} className="rounded-lg border p-4 space-y-2 w-full">
                <div className="flex items-start justify-between gap-4">
                  <span className="text-xs text-muted-foreground flex-1 min-w-0 break-words">
                    Reportado por {nombreDeReportero(reporterById, rep.reporter_id)} · {formatDate(rep.created_at)}
                  </span>
                  <span className="text-xs px-2 py-0.5 rounded-full font-medium bg-warning/10 text-foreground shrink-0 text-center">
                    {REPORT_REASON_LABELS[rep.reason as ReportReason] ?? rep.reason}
                  </span>
                </div>

                {rep.description && (
                  <p className="text-xs italic text-muted-foreground">&ldquo;{rep.description}&rdquo;</p>
                )}

                {una ? (
                  <div className="rounded-md bg-muted/40 p-3 space-y-1.5">
                    <p className="text-sm font-medium break-words">{una.title}</p>
                    {una.description && (
                      <p className="text-sm whitespace-pre-wrap break-words">{una.description}</p>
                    )}
                    {una.image_url && (
                      <a href={esPiezaInterna(una.image_url) ? undefined : una.image_url} target="_blank" rel="noopener noreferrer" className="block w-fit">
                        {/* La foto tal cual se subió, sin pasar por el optimizador. */}
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={una.image_url}
                          alt="Foto de la solicitud reportada"
                          className="h-32 w-64 max-w-full rounded-md object-cover"
                        />
                      </a>
                    )}
                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <span className="min-w-0 break-words">De {publicProfileName(una.pide, "?")}</span>
                      {una.status === "open" && (
                        <Link
                          href={`/solicitudes/${una.id}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label="Abrir la solicitud"
                          className="inline-flex min-h-11 min-w-11 items-center justify-center text-muted-foreground hover:text-foreground"
                        >
                          <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                        </Link>
                      )}
                    </div>
                    <span
                      className={`inline-block text-xs px-2 py-0.5 rounded-full font-medium ${una.status === "open" ? "bg-emerald-trust/10 text-emerald-trust" : "bg-muted text-muted-foreground"}`}
                    >
                      {COMO_ESTA[una.status]}
                    </span>
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground italic">
                    {errorLectura
                      ? "No se pudo leer la solicitud. Recarga la página en un momento."
                      : "Solicitud no encontrada (borrada)"}
                  </p>
                )}

                {/* Sin leerla no se sabe cómo está: nada que decidir todavía. */}
                {!errorLectura && (
                  <ReportRowActions
                    reportId={rep.id}
                    targetType="purchase_request"
                    targetId={rep.target_id}
                    targetHidden={una !== undefined && una.status !== "open"}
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
