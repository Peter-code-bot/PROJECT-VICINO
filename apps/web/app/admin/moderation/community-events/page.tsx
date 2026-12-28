import type { Metadata } from "next";
import Link from "next/link";
import * as Sentry from "@sentry/nextjs";
import { ArrowLeft, ExternalLink } from "lucide-react";
import { formatDate, publicProfileName, REPORT_REASON_LABELS, type ReportReason } from "@vicino/shared";
import { AvisoDeFallo } from "@/components/admin/aviso-de-fallo";
import { nombreDeReportero, reporterosPorId } from "@/lib/admin/reporteros";
import { reportadosPorSeguridadInfantil } from "@/lib/admin/seguridad-infantil";
import { requireAdminOrModeratorPage } from "@/lib/auth/require-admin-or-moderator-page";
import { conFotosFirmadas } from "@/lib/comunidades/eventos/leer-eventos";
import { rutaEvento, textoHorario } from "@/lib/comunidades/eventos/vista-evento";
import { createAdminClient } from "@/lib/supabase/admin";
import { ReportRowActions } from "../report-row-actions";

export const metadata: Metadata = { title: "Admin — Eventos reportados" };

/**
 * Los eventos reportados, con su foto firmada.
 *
 * community_events no se puede leer directo con ninguna sesion, y
 * detalle_evento no le ensena a quien modera ni lo ya oculto ni lo de una
 * comunidad privada. Por eso se lee con el cliente de servidor: llamar SOLO
 * despues de comprobar el rol. El punto del mapa no se pide: para decidir basta
 * con lo que la gente lee.
 */
async function leerEventosReportados(ids: string[]) {
  if (ids.length === 0) return { eventos: [], error: null };
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("community_events")
    .select(`
      id, community_id, titulo, descripcion, inicia_at, termina_at, lugar_nombre, lugar_direccion,
      foto_path, cancelado_at, oculto_por_moderacion,
      comunidad:communities!community_id(nombre, es_privada),
      creador:profiles!creado_por(nombre, user_id, es_vendedor, seller_type, nombre_negocio)
    `)
    .in("id", ids);
  if (error || data.length === 0) return { eventos: [], error };
  const eventos = await conFotosFirmadas(admin, data, (errorFotos) =>
    Sentry.captureException(errorFotos, { tags: { action: "firmar_fotos@community_events" } }),
  );
  return { eventos, error: null };
}

/** Eventos de comunidad con reportes vivos. */
export default async function CommunityEventsModerationPage() {
  const { supabase, isAdmin } = await requireAdminOrModeratorPage();

  // Sin embed de reporter: ver lib/admin/reporteros.ts (la FK va a auth.users).
  const { data: reports, error: errorReports } = await supabase
    .from("reports")
    .select("id, reason, description, status, created_at, target_id, reporter_id")
    .eq("target_type", "community_event")
    .in("status", ["pending", "reviewed"])
    .order("created_at", { ascending: false });
  if (errorReports) {
    Sentry.captureException(errorReports, { tags: { action: "reports@community_events" } });
  }

  const reporterById = await reporterosPorId(supabase, (reports ?? []).map((r) => r.reporter_id));
  const targetIds = [...new Set((reports ?? []).map((r) => r.target_id))];
  const { eventos, error: errorEventos } = await leerEventosReportados(targetIds);
  if (errorEventos) {
    Sentry.captureException(errorEventos, { tags: { action: "community_events@moderation" } });
  }
  const eventoById = new Map(eventos.map((evento) => [evento.id, evento]));
  const deSeguridadInfantil = await reportadosPorSeguridadInfantil("community_event", targetIds);

  return (
    <div className="space-y-4 flex flex-col flex-1 h-full">
      <Link
        href="/admin/moderation"
        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="w-4 h-4" /> Volver
      </Link>
      <h1 className="text-xl font-bold">Eventos reportados</h1>
      <p className="text-xs text-muted-foreground">
        A los 3 reportes activos, o al primero de seguridad infantil, el evento se oculta solo, junto con sus
        comentarios; si el equipo ya lo restauró, solo cuentan los que llegaron después. &ldquo;Restaurar&rdquo;
        deshace ese ocultamiento; &ldquo;Desestimar&rdquo; solo cierra el reporte.
      </p>

      {errorReports ? (
        <AvisoDeFallo>No se pudieron cargar los reportes</AvisoDeFallo>
      ) : !reports || reports.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center text-center py-12 space-y-2">
          <p className="text-4xl">✅</p>
          <p className="font-medium">Sin eventos reportados pendientes</p>
        </div>
      ) : (
        <div className="space-y-3">
          {reports.map((rep) => {
            const evento = eventoById.get(rep.target_id);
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

                {evento ? (
                  <div className="rounded-md bg-muted/40 p-3 space-y-1.5">
                    <p className="text-sm font-medium break-words">{evento.titulo}</p>
                    <p className="text-xs text-muted-foreground break-words">
                      {[
                        textoHorario(evento.inicia_at, evento.termina_at),
                        evento.lugar_nombre,
                        evento.lugar_direccion,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                    {evento.descripcion.trim() !== "" && (
                      <p className="text-sm whitespace-pre-wrap break-words">{evento.descripcion}</p>
                    )}
                    {evento.foto_url ? (
                      <a href={evento.foto_url} target="_blank" rel="noopener noreferrer" className="block w-fit">
                        {/* URL firmada de un bucket privado: <img> y no next/image. */}
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={evento.foto_url}
                          alt="Foto del evento reportado"
                          className="h-32 w-64 max-w-full rounded-md object-cover"
                        />
                      </a>
                    ) : (
                      evento.foto_path && (
                        <span className="flex h-32 w-64 max-w-full items-center justify-center rounded-md bg-muted text-xs text-muted-foreground">
                          Foto no disponible
                        </span>
                      )
                    )}
                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <span className="inline-flex items-center gap-1 min-w-0">
                        <span className="truncate">Comunidad: {evento.comunidad?.nombre ?? "?"}</span>
                        {/* Oculto, o en una comunidad privada sin ser miembro, su página da 404. */}
                        {!evento.oculto_por_moderacion && evento.comunidad?.es_privada === false && (
                          <Link
                            href={rutaEvento(evento.community_id, evento.id)}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label="Abrir la página del evento"
                            className="text-muted-foreground hover:text-foreground shrink-0"
                          >
                            <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                          </Link>
                        )}
                      </span>
                      <span className="hidden sm:inline">·</span>
                      <span className="truncate min-w-0">Creado por {publicProfileName(evento.creador, "?")}</span>
                    </div>
                    <div className="flex gap-2">
                      <span
                        className={`text-xs px-2 py-0.5 rounded-full font-medium ${evento.oculto_por_moderacion ? "bg-danger/10 text-danger" : "bg-emerald-trust/10 text-emerald-trust"}`}
                      >
                        {evento.oculto_por_moderacion ? "Oculto" : "Visible"}
                      </span>
                      {evento.cancelado_at && (
                        <span className="text-xs px-2 py-0.5 rounded-full bg-muted text-muted-foreground">
                          Cancelado
                        </span>
                      )}
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground italic">
                    {errorEventos
                      ? "No se pudo leer el evento. Recarga la página en un momento."
                      : "Evento no encontrado (borrado)"}
                  </p>
                )}

                {/* Sin leerlo no se sabe si ya está oculto: nada que decidir todavía. */}
                {!errorEventos && (
                  <ReportRowActions
                    reportId={rep.id}
                    targetType="community_event"
                    targetId={rep.target_id}
                    targetHidden={evento?.oculto_por_moderacion ?? false}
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
