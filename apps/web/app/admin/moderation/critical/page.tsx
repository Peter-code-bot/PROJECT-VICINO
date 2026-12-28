import Link from "next/link";
import * as Sentry from "@sentry/nextjs";
import { ArrowLeft, AlertOctagon } from "lucide-react";
import { AvisoSegundoFactor } from "@/components/admin/aviso-segundo-factor";
import { faltaSegundoFactor } from "@/lib/admin/exigir-segundo-factor";
import { requireAdminPage } from "@/lib/auth/require-admin-page";
import { formatDate } from "@vicino/shared";
import { AvisoDeFallo } from "@/components/admin/aviso-de-fallo";
import { CriticalReportForm } from "./critical-report-form";
import { nombreDeReportero, reporterosPorId } from "@/lib/admin/reporteros";
import type { Enums } from "@/types/database.types";

export const metadata = { title: "Admin — Reportes críticos" };

/** Como va el reporte en su cola. Que ya se haya decidido no lo quita de aqui: eso lo hace el folio. */
const COMO_VA: Record<Enums<"report_status">, string> = {
  pending: "Reporte abierto",
  reviewed: "Reporte abierto",
  resolved: "Reporte resuelto",
  dismissed: "Reporte desestimado",
};

/**
 * Vista exclusiva para reportes child_safety (CSAM). Muestra entradas en
 * critical_reports con authority_notified_at IS NULL (pendientes de denuncia
 * ante autoridad mexicana competente — Policía Cibernética / FGR).
 */
export default async function CriticalReportsPage() {
  const { supabase } = await requireAdminPage();
  const faltaFactor = await faltaSegundoFactor(supabase);

  // Sin el embed reporter:profiles!reporter_id dentro del reporte: la FK de
  // reports.reporter_id va a auth.users y PostgREST respondia 400 PGRST200 a
  // la consulta ENTERA, con lo que esta pagina --la de la denuncia legal--
  // pintaba "sin reportes criticos pendientes" con pendientes reales. Ver
  // lib/admin/reporteros.ts.
  const { data: pending, error: errorPendientes } = await supabase
    .from("critical_reports")
    .select(`
      id, created_at, notes,
      report:reports!report_id(
        id, target_type, target_id, description, created_at, reporter_id, status
      )
    `)
    .is("authority_notified_at", null)
    .order("created_at", { ascending: true });
  if (errorPendientes) {
    Sentry.captureException(errorPendientes, { tags: { action: "critical_reports@pendientes" } });
  }

  const reporterById = await reporterosPorId(
    supabase,
    (pending ?? []).map((cr) => {
      const r = Array.isArray(cr.report) ? cr.report[0] : cr.report;
      return r?.reporter_id;
    }),
  );

  const { data: notified, count: notifiedCount, error: errorHistorial } = await supabase
    .from("critical_reports")
    .select("id, authority_notified_at, authority_notification_reference, created_at", { count: "exact" })
    .not("authority_notified_at", "is", null)
    .order("authority_notified_at", { ascending: false })
    .limit(10);
  if (errorHistorial) {
    Sentry.captureException(errorHistorial, { tags: { action: "critical_reports@historial" } });
  }

  return (
    <div className="space-y-6">
      <Link
        href="/admin/moderation"
        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="w-4 h-4" /> Volver
      </Link>

      <div>
        <h1 className="text-xl font-bold flex items-center gap-2">
          <AlertOctagon className="w-5 h-5 text-red-600" />
          Reportes críticos — Acción legal
        </h1>
        <p className="text-sm text-muted-foreground mt-1">
          Reportes de seguridad infantil pendientes de denuncia ante autoridad
          mexicana competente (Policía Cibernética / FGR). Comprueba en la cola
          de cada tipo si el contenido ya está oculto.
        </p>
      </div>

      <div className="rounded-xl border border-red-500/40 bg-red-500/5 p-4 space-y-2">
        <p className="text-sm font-semibold text-red-700 dark:text-red-300">
          Procedimiento de denuncia
        </p>
        <ol className="text-xs text-red-700 dark:text-red-300 space-y-1 list-decimal list-inside">
          <li>Recopilar evidencia (capturas, target_id, reporter info).</li>
          <li>Presentar denuncia ante <strong>Policía Cibernética CDMX/Estatal</strong> o <strong>FGR — Fiscalía Especial</strong>.</li>
          <li>Obtener folio/expediente.</li>
          <li>Marcar abajo el reporte como notificado con folio.</li>
          <li>Conservar comprobantes ≥ 5 años (obligación legal).</li>
        </ol>
      </div>

      {errorPendientes ? (
        <AvisoDeFallo>No se pudieron cargar los reportes críticos</AvisoDeFallo>
      ) : !pending || pending.length === 0 ? (
        <div className="text-center py-12 space-y-2">
          <p className="text-4xl">✅</p>
          <p className="font-medium">Sin reportes críticos pendientes</p>
        </div>
      ) : (
        <div className="space-y-3">
          {faltaFactor && (
            <AvisoSegundoFactor volver="denuncias">
              Para marcar una denuncia como presentada, verifica antes tu sesión con tu segundo factor.
            </AvisoSegundoFactor>
          )}
          {pending.map((cr) => {
            const r = Array.isArray(cr.report) ? cr.report[0] : cr.report;
            if (!r) return null;
            const reporter = r.reporter_id === null ? undefined : reporterById.get(r.reporter_id);
            return (
              <div key={cr.id} className="rounded-lg border border-red-500/40 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs text-muted-foreground">
                    Recibido {formatDate(cr.created_at)} · <strong>{COMO_VA[r.status as Enums<"report_status">]}</strong>
                  </span>
                  <span className="text-xs px-2 py-0.5 rounded-full bg-red-500/10 text-red-600 font-semibold">
                    CHILD_SAFETY
                  </span>
                </div>

                <div className="space-y-1">
                  <p className="text-sm">
                    <strong>Target:</strong> {r.target_type} / <code className="text-xs">{r.target_id}</code>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Reportado por: {nombreDeReportero(reporterById, r.reporter_id)}
                    {reporter?.user_id ? ` (@${reporter.user_id})` : ""}
                  </p>
                  {r.description && (
                    <p className="text-sm italic text-muted-foreground">&ldquo;{r.description}&rdquo;</p>
                  )}
                </div>

                <CriticalReportForm criticalReportId={cr.id} />
              </div>
            );
          })}
        </div>
      )}

      {errorHistorial && (
        <p role="alert" className="text-xs text-muted-foreground">
          No se pudo cargar el historial de denuncias. Recarga la página en un momento.
        </p>
      )}
      {notified && notified.length > 0 && (
        <details className="rounded-xl border border-border/40 p-4">
          <summary className="text-sm font-medium cursor-pointer">
            Historial de denuncias presentadas ({notifiedCount ?? 0})
          </summary>
          <div className="mt-3 space-y-2 text-xs">
            {notified.map((n) => (
              <div key={n.id} className="flex items-center justify-between border-t border-border/40 pt-2 first:border-t-0 first:pt-0">
                <span className="text-muted-foreground">
                  Folio: <code>{n.authority_notification_reference ?? "(sin folio)"}</code>
                </span>
                <span className="text-muted-foreground">
                  {n.authority_notified_at ? formatDate(n.authority_notified_at) : "—"}
                </span>
              </div>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}
