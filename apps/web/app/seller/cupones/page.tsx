import { redirect } from "next/navigation";
import Link from "next/link";
import * as Sentry from "@sentry/nextjs";
import { createClient } from "@/lib/supabase/server";
import { partesEnPuebla } from "@/lib/comunidades/eventos/hora-puebla";
import { catalogFailure } from "@/lib/catalogo/estado-consulta";
import { CatalogQueryState } from "@/components/shared/catalog-query-state";
import { formatPrice } from "@vicino/shared";
import { CouponActions } from "./coupon-actions";

export const metadata = { title: "Mis cupones" };

// El vencimiento es un dia que se elige en un <input type="date"> y se guarda
// como medianoche UTC: leido en hora de Puebla (formatDate) saldria el anterior.
const diaElegido = new Intl.DateTimeFormat("es-MX", {
  year: "numeric",
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

export default async function CuponesPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { data: coupons, error: couponsError } = await supabase
    .from("coupons")
    .select("*")
    .eq("vendedor_id", user.id)
    .order("created_at", { ascending: false });
  // Un fallo no es «Sin cupones».
  if (couponsError) Sentry.captureException(couponsError, { tags: { surface: "mis-cupones" } });
  const hoy = partesEnPuebla(new Date().toISOString()).fecha;

  return (
    <div className="space-y-6 min-w-0">
      <div className="flex items-center justify-between gap-3 min-w-0">
        <h1 className="text-xl font-bold truncate">Cupones</h1>
        <Link
          href="/seller/cupones/nuevo"
          className="rounded-[var(--r-pill)] bg-[color:var(--fg)] px-3 sm:px-4 py-2 text-xs sm:text-sm font-medium text-[color:var(--bg)] hover:opacity-90 transition-colors shrink-0 whitespace-nowrap"
        >
          <span className="hidden sm:inline">Crear cupón</span>
          <span className="sm:hidden">Crear</span>
        </Link>
      </div>

      {couponsError ? (
        <CatalogQueryState failure={catalogFailure(couponsError)} section="tus cupones" />
      ) : coupons && coupons.length > 0 ? (
        <div className="space-y-3">
          {coupons.map((c) => {
            // `activo` admite NULL en la base (BOOLEAN DEFAULT TRUE, sin NOT
            // NULL). El nulo NO es "activo": la policy publica filtra con
            // `activo = TRUE`, que con NULL da NULL, asi que un cupon en ese
            // estado ya no lo ve ningun comprador. Lo normalizamos una sola vez
            // para que el badge y el toggle de CouponActions usen el mismo
            // criterio y el vendedor no active lo que cree estar apagando.
            const activo = c.activo ?? false;
            // El mismo corte que en la publicacion: sirve hasta que su dia termina en Puebla.
            const vencido = c.fecha_expiracion !== null && c.fecha_expiracion.slice(0, 10) < hoy;
            const seVe = activo && !vencido;

            return (
              <div key={c.id} className="rounded-[var(--r-xl)] bg-[color:var(--sidebar-bg)] p-4 space-y-2 min-w-0 overflow-hidden">
                <div className="flex items-center justify-between gap-3 min-w-0">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-mono font-bold text-sm bg-[color:var(--bg-elev-2)] text-[color:var(--fg)] px-2 py-0.5 rounded-[var(--r-sm)] truncate min-w-0">
                      {c.codigo}
                    </span>
                    <span
                      className={`text-xs px-2 py-0.5 rounded-[var(--r-pill)] font-medium shrink-0 ${seVe ? "bg-[color:var(--fg)] text-[color:var(--bg)]" : "bg-[color:var(--bg-elev-2)] text-[color:var(--fg-dim)] border border-[color:var(--border)]"}`}
                    >
                      {vencido ? "Vencido" : activo ? "Activo" : "Inactivo"}
                    </span>
                  </div>
                  <CouponActions id={c.id} codigo={c.codigo} activo={activo} />
                </div>
                <p className="text-sm">
                  {c.tipo_descuento === "porcentaje"
                    ? `${c.valor}% de descuento`
                    : `${formatPrice(c.valor)} MXN de descuento`}
                </p>
                <div className="flex gap-4 text-xs text-[color:var(--fg-muted)]">
                  {c.fecha_expiracion && (
                    <span>Expira: {diaElegido.format(new Date(c.fecha_expiracion))}</span>
                  )}
                  {c.usos_maximos && (
                    <span>
                      Usos: {c.usos_actuales}/{c.usos_maximos}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="text-center py-12 space-y-2">
          <p className="text-4xl">🏷️</p>
          <p className="font-medium">Sin cupones</p>
          <p className="text-sm text-[color:var(--fg-muted)]">
            Crea cupones para atraer compradores. Se muestran en tus productos.
          </p>
        </div>
      )}
    </div>
  );
}
