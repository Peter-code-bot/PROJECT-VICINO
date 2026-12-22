import { publicProfileName } from "@vicino/shared";
import Link from "next/link";
import { ArrowLeft, ExternalLink } from "lucide-react";
import { requireAdminOrModeratorPage } from "@/lib/auth/require-admin-or-moderator-page";
import { formatDate, formatPrice, primaryCategorySlug, REPORT_REASON_LABELS, type ReportReason } from "@vicino/shared";
import { priceFallbackLabel } from "@/lib/price-mode";
import { ReportRowActions } from "../report-row-actions";
import { reporterosPorId } from "@/lib/admin/reporteros";
import { reportadosPorSeguridadInfantil } from "@/lib/admin/seguridad-infantil";

export const metadata = { title: "Admin — Productos reportados" };

export default async function ListingsModerationPage() {
  const { supabase, isAdmin } = await requireAdminOrModeratorPage();

  // Sin embed de reporter: ver lib/admin/reporteros.ts (la FK va a auth.users
  // y `profiles!reporter_id` respondia 400, que se leia como "sin reportes").
  const { data: reports } = await supabase
    .from("reports")
    .select("id, reason, description, status, created_at, target_id, reporter_id")
    .eq("target_type", "listing")
    .in("status", ["pending", "reviewed"])
    .order("created_at", { ascending: false });

  const reporterById = await reporterosPorId(supabase, (reports ?? []).map((r) => r.reporter_id));
  const targetIds = (reports ?? []).map((r) => r.target_id);
  const deSeguridadInfantil = await reportadosPorSeguridadInfantil("listing", targetIds);
  // MP#08 #4 Fase 1B: SELECT incluye product_categories embed (solo slug)
  // para derivar el href via primaryCategorySlug. nombre no necesario aqui.
  const { data: listings } = targetIds.length > 0
    ? await supabase
        .from("products_services")
        .select(`
          id, titulo, precio, modo_precio, slug, categoria, is_hidden, estatus, imagen_principal,
          creador:profiles!creador_id(nombre, user_id, es_vendedor, seller_type, nombre_negocio),
          product_categories(is_primary, categories(slug))
        `)
        .in("id", targetIds)
    : { data: [] };

  const listingById = new Map((listings ?? []).map((l) => [l.id, l]));

  return (
    <div className="space-y-4 flex flex-col flex-1 h-full">
      <Link
        href="/admin/moderation"
        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="w-4 h-4" /> Volver
      </Link>
      <h1 className="text-xl font-bold">Productos reportados</h1>

      {!reports || reports.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center text-center py-12 space-y-2">
          <p className="text-4xl">✅</p>
          <p className="font-medium">Sin productos reportados pendientes</p>
        </div>
      ) : (
        <div className="space-y-3">
          {reports.map((rep) => {
            const listing = listingById.get(rep.target_id);
            const creador = listing && (Array.isArray(listing.creador) ? listing.creador[0] : listing.creador);
            const reporter = reporterById.get(rep.reporter_id);
            return (
              <div key={rep.id} className="rounded-lg border p-4 space-y-2 w-full">
                <div className="flex items-start justify-between gap-4">
                  <span className="text-xs text-muted-foreground flex-1 min-w-0 break-words">
                    Reportado por {publicProfileName(reporter, "?")} · {formatDate(rep.created_at)}
                  </span>
                  <span className="text-xs px-2 py-0.5 rounded-full font-medium bg-warning/10 text-warning shrink-0 text-center">
                    {REPORT_REASON_LABELS[rep.reason as ReportReason] ?? rep.reason}
                  </span>
                </div>

                {rep.description && (
                  <p className="text-xs italic text-muted-foreground">&ldquo;{rep.description}&rdquo;</p>
                )}

                {listing ? (
                  <div className="rounded-md bg-muted/40 p-3 space-y-1.5">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium truncate">{listing.titulo}</span>
                      <Link
                        href={`/${primaryCategorySlug((listing as { product_categories?: unknown }).product_categories) ?? listing.categoria}/${listing.slug}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-muted-foreground hover:text-foreground"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </Link>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <span>{formatPrice(listing.precio) ?? priceFallbackLabel(listing.modo_precio)}</span>
                      <span className="hidden sm:inline">·</span>
                      <span className="truncate flex-1 min-w-0">Vendedor: {publicProfileName(creador, "?")}</span>
                    </div>
                    <div className="flex gap-2">
                      <span
                        className={`text-xs px-2 py-0.5 rounded-full font-medium ${listing.is_hidden ? "bg-danger/10 text-danger" : "bg-emerald-trust/10 text-emerald-trust"}`}
                      >
                        {listing.is_hidden ? "Oculto" : "Visible"}
                      </span>
                      <span className="text-xs px-2 py-0.5 rounded-full bg-muted text-muted-foreground">
                        {listing.estatus}
                      </span>
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground italic">Producto no encontrado</p>
                )}

                <ReportRowActions
                  reportId={rep.id}
                  targetType="listing"
                  targetId={rep.target_id}
                  targetHidden={listing?.is_hidden ?? false}
                  isAdmin={isAdmin}
                  seguridadInfantil={deSeguridadInfantil.has(rep.target_id)}
                />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
