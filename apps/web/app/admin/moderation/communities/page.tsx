import type { Metadata } from "next";
import Link from "next/link";
import * as Sentry from "@sentry/nextjs";
import { ArrowLeft, ExternalLink } from "lucide-react";
import { formatDate, publicProfileName, REPORT_REASON_LABELS, type ReportReason } from "@vicino/shared";
import { AvisoDeFallo } from "@/components/admin/aviso-de-fallo";
import { nombreDeReportero, reporterosPorId } from "@/lib/admin/reporteros";
import { reportadosPorSeguridadInfantil } from "@/lib/admin/seguridad-infantil";
import { requireAdminOrModeratorPage } from "@/lib/auth/require-admin-or-moderator-page";
import { COMMUNITY_PHOTO_BUCKET, readCommunityPhotoPath } from "@/lib/comunidades/group-photo";
import { firmarImagenesComunidad } from "@/lib/comunidades/media";
import { createAdminClient } from "@/lib/supabase/admin";
import { ReportRowActions } from "../report-row-actions";

export const metadata: Metadata = { title: "Admin — Comunidades reportadas" };

/**
 * Las comunidades reportadas, con su foto firmada.
 *
 * La sesión de quien modera no lee una comunidad privada ajena ni una ya oculta.
 * Por eso se lee con el cliente de servidor: llamar SOLO después de comprobar el rol.
 */
async function leerReportadas(ids: string[]) {
  if (ids.length === 0) return { comunidades: [], error: null };
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("communities")
    .select(`
      id, nombre, descripcion, foto_path, es_privada, is_hidden, archived_at, miembros_count,
      administra:profiles!owner_id(nombre, user_id, es_vendedor, seller_type, nombre_negocio)
    `)
    .in("id", ids);
  if (error) return { comunidades: [], error };
  const conRuta = data.map((comunidad) => ({ ...comunidad, ruta: readCommunityPhotoPath(comunidad.foto_path, comunidad.id) }));
  const firmas = await firmarImagenesComunidad(
    admin,
    conRuta.flatMap(({ ruta }) => ruta ?? []),
    (errorFotos) => Sentry.captureException(errorFotos, { tags: { action: "firmar_fotos@communities" } }),
    COMMUNITY_PHOTO_BUCKET,
  );
  return {
    comunidades: conRuta.map((comunidad) => ({ ...comunidad, foto_url: comunidad.ruta ? firmas.get(comunidad.ruta) : undefined })),
    error: null,
  };
}

/** Comunidades enteras con reportes vivos: por su nombre, su foto o su propósito. */
export default async function CommunitiesModerationPage() {
  const { supabase, isAdmin } = await requireAdminOrModeratorPage();

  // Sin embed de reporter: ver lib/admin/reporteros.ts (la FK va a auth.users).
  const { data: reports, error: errorReports } = await supabase
    .from("reports")
    .select("id, reason, description, status, created_at, target_id, reporter_id")
    .eq("target_type", "community")
    .in("status", ["pending", "reviewed"])
    .order("created_at", { ascending: false });
  if (errorReports) {
    Sentry.captureException(errorReports, { tags: { action: "reports@communities" } });
  }

  const reporterById = await reporterosPorId(supabase, (reports ?? []).map((r) => r.reporter_id));
  const targetIds = [...new Set((reports ?? []).map((r) => r.target_id))];
  const { comunidades, error: errorLectura } = await leerReportadas(targetIds);
  if (errorLectura) {
    Sentry.captureException(errorLectura, { tags: { action: "communities@moderation" } });
  }
  const porId = new Map(comunidades.map((una) => [una.id, una]));
  const deSeguridadInfantil = await reportadosPorSeguridadInfantil("community", targetIds);

  return (
    <div className="space-y-4 flex flex-col flex-1 h-full">
      <Link
        href="/admin/moderation"
        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="w-4 h-4" /> Volver
      </Link>
      <h1 className="text-xl font-bold">Comunidades reportadas</h1>
      <p className="text-xs text-muted-foreground">
        Una comunidad no se oculta sola, por más reportes que tenga: lo decides tú. Ocultarla la quita para todos, también
        para sus miembros; &ldquo;Restaurar&rdquo; la devuelve. Si el problema es una publicación, repórtala u ocúltala
        aparte.
      </p>

      {errorReports ? (
        <AvisoDeFallo>No se pudieron cargar los reportes</AvisoDeFallo>
      ) : !reports || reports.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center text-center py-12 space-y-2">
          <p className="text-4xl">✅</p>
          <p className="font-medium">Sin comunidades reportadas pendientes</p>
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
                    <p className="text-sm font-medium break-words">{una.nombre}</p>
                    {una.descripcion && (
                      <p className="text-sm whitespace-pre-wrap break-words">{una.descripcion}</p>
                    )}
                    {una.foto_url ? (
                      <a href={una.foto_url} target="_blank" rel="noopener noreferrer" className="block w-fit">
                        {/* URL firmada de un bucket privado: <img> y no next/image. */}
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={una.foto_url}
                          alt="Foto de la comunidad reportada"
                          className="h-32 w-32 rounded-md object-cover"
                        />
                      </a>
                    ) : (
                      una.foto_path && (
                        <span className="flex h-32 w-32 items-center justify-center rounded-md bg-muted text-center text-xs text-muted-foreground">
                          Foto no disponible
                        </span>
                      )
                    )}
                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <span className="min-w-0 break-words">Administra: {publicProfileName(una.administra, "nadie")}</span>
                      <span>·</span>
                      <span>{una.miembros_count === 1 ? "1 persona" : `${una.miembros_count} personas`}</span>
                      {/* Oculta, archivada o privada sin ser miembro, su página no enseña nada más. */}
                      {!una.is_hidden && !una.archived_at && !una.es_privada && (
                        <Link
                          href={`/comunidades/${una.id}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label="Abrir la comunidad"
                          className="inline-flex min-h-11 min-w-11 items-center justify-center text-muted-foreground hover:text-foreground"
                        >
                          <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                        </Link>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <span
                        className={`text-xs px-2 py-0.5 rounded-full font-medium ${una.is_hidden ? "bg-danger/10 text-danger" : "bg-emerald-trust/10 text-emerald-trust"}`}
                      >
                        {una.is_hidden ? "Oculta" : "Visible"}
                      </span>
                      <span className="text-xs px-2 py-0.5 rounded-full bg-muted text-muted-foreground">
                        {una.es_privada ? "Privada" : "Pública"}
                      </span>
                      {una.archived_at && (
                        <span className="text-xs px-2 py-0.5 rounded-full bg-muted text-muted-foreground">Archivada</span>
                      )}
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground italic">
                    {errorLectura
                      ? "No se pudo leer la comunidad. Recarga la página en un momento."
                      : "Comunidad no encontrada (borrada)"}
                  </p>
                )}

                {/* Sin leerla no se sabe cómo está: nada que decidir todavía. */}
                {!errorLectura && (
                  <ReportRowActions
                    reportId={rep.id}
                    targetType="community"
                    targetId={rep.target_id}
                    targetHidden={una?.is_hidden ?? false}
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
