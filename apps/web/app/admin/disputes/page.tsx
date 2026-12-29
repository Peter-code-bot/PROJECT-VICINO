import * as Sentry from "@sentry/nextjs";
import { publicProfileName } from "@vicino/shared";
import { AvisoDeFallo } from "@/components/admin/aviso-de-fallo";
import { requireAdminPage } from "@/lib/auth/require-admin-page";
import { AvisoSegundoFactor } from "@/components/admin/aviso-segundo-factor";
import { faltaSegundoFactor } from "@/lib/admin/exigir-segundo-factor";
import { formatDate } from "@vicino/shared";
import { DisputeActions } from "./dispute-actions";

export const metadata = { title: "Admin — Disputas" };

/**
 * Sin id: esa persona borró su cuenta y la disputa se conserva sin ella
 * (20261223233000_baja_conserva_disputas). Con id y sin perfil, «Usuario».
 */
function nombreDeParte(id: string | null, perfil: unknown): string {
  return id === null ? "Cuenta eliminada" : publicProfileName(perfil, "Usuario");
}

export default async function DisputesPage() {
  const { supabase } = await requireAdminPage();
  const faltaFactor = await faltaSegundoFactor(supabase);

  const { data: disputes, error } = await supabase
    .from("disputes")
    .select(
      `
      id, motivo, descripcion, status, created_at, reporter_id, reported_id,
      reporter:profiles!reporter_id(nombre, es_vendedor, seller_type, nombre_negocio),
      reported:profiles!reported_id(nombre, es_vendedor, seller_type, nombre_negocio),
      sale_confirmations(precio_acordado, products_services(titulo))
    `
    )
    .in("status", ["open", "under_review"])
    .order("created_at", { ascending: true });
  if (error) {
    Sentry.captureException(error, { tags: { action: "disputes@admin" } });
  }

  return (
    <div className="space-y-4 flex flex-col flex-1 h-full">
      <h1 className="text-xl font-bold">Disputas</h1>

      {error ? (
        <AvisoDeFallo>No se pudieron cargar las disputas</AvisoDeFallo>
      ) : disputes && disputes.length > 0 ? (
        <div className="space-y-4">
          {faltaFactor && (
            <AvisoSegundoFactor volver="disputas">
              Para resolver una disputa, verifica antes tu sesión con tu segundo factor.
            </AvisoSegundoFactor>
          )}
          {disputes.map((d) => {
            const reporter = Array.isArray(d.reporter) ? d.reporter[0] : d.reporter;
            const reported = Array.isArray(d.reported) ? d.reported[0] : d.reported;
            const sale = Array.isArray(d.sale_confirmations) ? d.sale_confirmations[0] : d.sale_confirmations;
            const product = sale?.products_services
              ? (Array.isArray(sale.products_services) ? sale.products_services[0] : sale.products_services)
              : null;

            return (
              <div key={d.id} className="rounded-lg border p-4 space-y-3 w-full">
                <div className="flex items-start justify-between gap-4">
                  <span className="font-medium text-sm flex-1 min-w-0 break-words">{d.motivo}</span>
                  {/* created_at no es NOT NULL en la base (solo tiene DEFAULT),
                      asi que la fecha puede faltar: guion en vez de "Invalid Date". */}
                  <span className="text-xs text-muted-foreground shrink-0">
                    {d.created_at ? formatDate(d.created_at) : "—"}
                  </span>
                </div>
                <div className="text-xs text-muted-foreground space-y-1">
                  <p>Reporta: <strong>{nombreDeParte(d.reporter_id, reporter)}</strong></p>
                  <p>Reportado: <strong>{nombreDeParte(d.reported_id, reported)}</strong></p>
                  {product && <p>Producto: {product.titulo}</p>}
                </div>
                {d.descripcion && (
                  <p className="text-sm">{d.descripcion}</p>
                )}
                <DisputeActions id={d.id} />
              </div>
            );
          })}
        </div>
      ) : (
        <div className="flex-1 flex flex-col items-center justify-center text-center py-12 space-y-2">
          <p className="text-4xl">✅</p>
          <p className="font-medium">Sin disputas abiertas</p>
        </div>
      )}
    </div>
  );
}
