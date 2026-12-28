import { publicProfileName } from "@vicino/shared";
import Link from "next/link";
import * as Sentry from "@sentry/nextjs";
import { ArrowLeft, ExternalLink } from "lucide-react";
import { AvisoSegundoFactor } from "@/components/admin/aviso-segundo-factor";
import { faltaSegundoFactor } from "@/lib/admin/exigir-segundo-factor";
import { requireAdminOrModeratorPage } from "@/lib/auth/require-admin-or-moderator-page";
import { formatDate, REPORT_REASON_LABELS, type ReportReason } from "@vicino/shared";
import { AvisoDeFallo } from "@/components/admin/aviso-de-fallo";
import { InsigniasDeConfianza } from "@/components/shared/insignias-de-confianza";
import { ReportRowActions } from "../report-row-actions";
import { nombreDeReportero, reporterosPorId } from "@/lib/admin/reporteros";

export const metadata = { title: "Admin — Usuarios reportados" };

export default async function UsersModerationPage() {
  const { supabase, isAdmin } = await requireAdminOrModeratorPage();
  // Solo un admin suspende o restaura cuentas: a quien modera no se le pide nada.
  const faltaFactor = isAdmin && (await faltaSegundoFactor(supabase));

  // Sin embed de reporter: ver lib/admin/reporteros.ts (la FK va a auth.users
  // y `profiles!reporter_id` respondia 400, que se leia como "sin reportes").
  const { data: reports, error: errorReports } = await supabase
    .from("reports")
    .select("id, reason, description, status, created_at, target_id, reporter_id")
    .eq("target_type", "user")
    .in("status", ["pending", "reviewed"])
    .order("created_at", { ascending: false });
  if (errorReports) {
    Sentry.captureException(errorReports, { tags: { action: "reports@users" } });
  }

  const reporterById = await reporterosPorId(supabase, (reports ?? []).map((r) => r.reporter_id));
  const targetIds = (reports ?? []).map((r) => r.target_id);
  const { data: profiles, error: errorProfiles } = targetIds.length > 0
    ? await supabase
        .from("profiles")
        .select("id, nombre, user_id, username, foto, es_vendedor, nombre_negocio, is_hidden, trust_level, trust_points, is_verified, created_at, seller_type")
        .in("id", targetIds)
    : { data: [], error: null };
  if (errorProfiles) {
    Sentry.captureException(errorProfiles, { tags: { action: "profiles@moderation" } });
  }

  const profileById = new Map((profiles ?? []).map((p) => [p.id, p]));

  return (
    <div className="space-y-4">
      <Link
        href="/admin/moderation"
        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="w-4 h-4" /> Volver
      </Link>
      <h1 className="text-xl font-bold">Usuarios reportados</h1>

      {errorReports ? (
        <AvisoDeFallo>No se pudieron cargar los reportes</AvisoDeFallo>
      ) : !reports || reports.length === 0 ? (
        <div className="text-center py-12 space-y-2">
          <p className="text-4xl">✅</p>
          <p className="font-medium">Sin usuarios reportados pendientes</p>
        </div>
      ) : (
        <div className="space-y-3">
          {faltaFactor && (
            <AvisoSegundoFactor volver="usuarios-reportados">
              Para suspender o restaurar una cuenta, verifica antes tu sesión con tu segundo factor.
            </AvisoSegundoFactor>
          )}
          {reports.map((rep) => {
            const profile = profileById.get(rep.target_id);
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

                {profile ? (
                  <div className="rounded-md bg-muted/40 p-3 space-y-1.5">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium">
                        {publicProfileName(profile)}
                      </span>
                      {/* El @ puede cambiar; user_id no. Se ensenan los dos
                          para que un reporte que cite cualquiera de ellos
                          siga apuntando a la persona correcta. */}
                      {profile.username && (
                        <span className="text-xs text-muted-foreground">@{profile.username}</span>
                      )}
                      {profile.user_id && profile.user_id !== profile.username && (
                        <span className="text-[10px] font-mono text-muted-foreground">
                          {profile.user_id}
                        </span>
                      )}
                      <Link
                        href={`/vendedor/${profile.id}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-muted-foreground hover:text-foreground"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </Link>
                    </div>
                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      <InsigniasDeConfianza cuenta={profile} />
                      {/* created_at no es NOT NULL en la base (solo tiene
                          DEFAULT). Sin fecha no hay antiguedad que ensenar, asi
                          que se cae el dato entero con su separador en vez de
                          dejar un "Miembro desde" colgando. */}
                      {profile.created_at && (
                        <>
                          <span>·</span>
                          <span>Miembro desde {formatDate(profile.created_at)}</span>
                        </>
                      )}
                    </div>
                    <span
                      className={`inline-block text-xs px-2 py-0.5 rounded-full ${profile.is_hidden ? "bg-red-50 text-red-500" : "bg-green-50 text-green-600"}`}
                    >
                      {profile.is_hidden ? "Cuenta suspendida" : "Cuenta activa"}
                    </span>
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground italic">
                    {errorProfiles
                      ? "No se pudo leer la cuenta. Recarga la página en un momento."
                      : "Usuario no encontrado"}
                  </p>
                )}

                {/* Sin leerla no se sabe si ya está oculta: nada que decidir todavía. */}
                {!errorProfiles && (
                  <ReportRowActions
                    reportId={rep.id}
                    targetType="user"
                    targetId={rep.target_id}
                    targetHidden={profile?.is_hidden ?? false}
                    isAdmin={isAdmin}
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
