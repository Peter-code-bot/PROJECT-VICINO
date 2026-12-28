import * as Sentry from "@sentry/nextjs";
import { redirect } from "next/navigation";
import Link from "next/link";
import { CatalogQueryState } from "@/components/shared/catalog-query-state";
import { catalogFailure } from "@/lib/catalogo/estado-consulta";
import { createClient } from "@/lib/supabase/server";
import { RatingStars } from "@/components/shared/rating-stars";
import { periodoEnCdmx } from "@/lib/rankings/periodos";
import { formatPrice } from "@vicino/shared";
import { TRUST_LEVELS } from "@vicino/shared";
import { leerConfianza } from "@/lib/perfil/confianza";
import { tamanoDelTotal } from "@/lib/precio/tamano-del-total";
import { cn } from "@/lib/utils";
import { leerReembolsos } from "@/lib/pagos/leer-reembolsos";
import { faltaSaber, sinDevueltas, totalVendido } from "@/lib/pagos/reembolsos";
import { AvisoEnRevision } from "@/components/shared/aviso-en-revision";
import { BotonActualizar } from "@/components/shared/boton-actualizar";
import { SelloVerificado } from "@/components/shared/sello-verificado";
import { Star, ChevronRight } from "lucide-react";
import { ComoGanoPuntos } from "./como-gano-puntos";
import { cargarOportunidades, TeEsperanYOportunidades } from "./oportunidades-cerca";
import { SiguientePaso } from "./siguiente-paso";
import { cargarPendientes } from "./te-esperan";

export const metadata = { title: "Dashboard Vendedor" };

const SIN_TOTAL = "No pudimos calcular tu total. Recarga la página en un momento.";

/** En lugar de un total que podría ser falso. */
function SinTotal() {
  return (
    <>
      <p role="status" className="text-sm font-semibold text-[color:var(--fg)]">{SIN_TOTAL}</p>
      <BotonActualizar mensaje={SIN_TOTAL} />
    </>
  );
}

export default async function SellerOverviewPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  // Aquí no se espera: son varias consultas, y la página sale sin ellas.
  const oportunidades = cargarOportunidades(supabase, user.id);

  // Sales this month: el mes de Puebla (UTC-6 todo el año), no el del servidor, que va en UTC.
  const startOfMonth = `${periodoEnCdmx(new Date())}-01T00:00:00-06:00`;
  // Las que están en revisión solo las ve su dueño, tengan el estatus que tengan: se cuentan aparte.
  const publicaciones = (enRevision: boolean, ...estatus: ("disponible" | "pausado" | "agotado" | "borrador")[]) =>
    supabase
      .from("products_services")
      .select("id", { count: "exact", head: true })
      .throwOnError()
      .eq("creador_id", user.id)
      .eq("is_hidden", enRevision)
      .in("estatus", estatus)
      .then(({ count }) => {
        // Puede llegar sin error y sin número, y eso no es un cero.
        if (count === null) throw new Error("No se pudieron contar las publicaciones");
        return count;
      });

  const [
    { data: profile },
    { data: monthlySales },
    activeListings,
    inactiveListings,
    enRevision,
    { data: completedSales },
    { data: sellerReviews },
    pendientes,
    reembolsos,
  ] = await Promise.all([
    supabase
      .from("profiles")
      .select("trust_level, trust_points, average_rating, reviews_count, total_sales, is_verified, is_hidden")
      .throwOnError()
      .eq("id", user.id)
      .single(),
    supabase
      .from("sale_confirmations")
      .select("id, status, modo_cobro, precio_acordado")
      .throwOnError()
      .eq("seller_id", user.id)
      .eq("status", "completed")
      .gte("completed_at", startOfMonth),
    publicaciones(false, "disponible"),
    publicaciones(false, "pausado", "agotado", "borrador"),
    publicaciones(true, "disponible", "pausado", "agotado", "borrador"),
    // Pending reviews (completed sales without seller_to_buyer review). También dicen si alguna se cobró con tarjeta.
    supabase
      .from("sale_confirmations")
      .select("id, status, modo_cobro")
      .throwOnError()
      .eq("seller_id", user.id)
      .eq("status", "completed"),
    supabase
      .from("reviews")
      .select("sale_confirmation_id")
      .throwOnError()
      .eq("reviewer_id", user.id)
      .eq("review_type", "seller_to_buyer"),
    // Es un añadido: si no se puede leer, se dice ahí y el resto del panel sigue.
    cargarPendientes(supabase, user.id).catch((error: unknown) => {
      Sentry.captureException(error, { tags: { surface: "seller-te-esperan" } });
      return catalogFailure(error);
    }),
    leerReembolsos(supabase, "seller_id", user.id),
  ]);

  // Lo que se devolvió no se vendió. Sin poder saberlo no hay total que decir.
  const vendidoEsteMes = formatPrice(totalVendido(monthlySales ?? [], reembolsos));
  const ventasTotales = faltaSaber(completedSales ?? [], reembolsos) ? null : sinDevueltas(profile?.total_sales ?? 0, reembolsos ?? {});
  const reviewedIds = new Set(sellerReviews?.map((r) => r.sale_confirmation_id) ?? []);
  const pendingReviews = completedSales?.filter((s) => !reviewedIds.has(s.id)).length ?? 0;
  const sinResenas = !profile?.reviews_count;

  const cuentaEnRevision = profile?.is_hidden === true;
  const activas = cuentaEnRevision ? 0 : activeListings;

  const { verificada, nivel } = leerConfianza(profile);
  const trustConfig = TRUST_LEVELS[nivel];
  const sortedLevels = Object.entries(TRUST_LEVELS).sort((a, b) => a[1].minPoints - b[1].minPoints);
  const nextLevel = sortedLevels.find(
    ([, v]) => v.minPoints > (profile?.trust_points ?? 0)
  );

  const currentLevelPoints = trustConfig.minPoints;
  const nextLevelPoints = nextLevel ? nextLevel[1].minPoints : profile?.trust_points ?? 0;

  const progressPercent = nextLevel
    ? Math.min(100, Math.max(0, ((profile?.trust_points ?? 0) - currentLevelPoints) / (nextLevelPoints - currentLevelPoints)) * 100)
    : 100;

  return (
    <div className="space-y-6 animate-fade-in-up min-w-0">
      <div className="min-w-0">
        <h1 className="text-xl font-bold mb-1 truncate">Mi Tienda</h1>
        <p className="text-sm text-[color:var(--fg-muted)] truncate">Resumen de tu actividad y métricas de ventas</p>
      </div>

      {(cuentaEnRevision || enRevision > 0) && <AvisoEnRevision de={cuentaEnRevision ? "cuenta" : enRevision} />}

      {Array.isArray(pendientes)
        // Con la cuenta en revisión no se puede ofertar.
        ? <TeEsperanYOportunidades pendientes={pendientes} oportunidades={cuentaEnRevision ? null : oportunidades} />
        : <CatalogQueryState failure={pendientes} section="lo que te espera" />}

      {/* Con la cuenta en revisión, publicar o compartir la tienda no lleva a nadie a verla. */}
      {!cuentaEnRevision && (
        <SiguientePaso vendedorId={user.id} activas={activas} sinVerse={inactiveListings + enRevision} />
      )}

      {/* 4 Métricas en Grid 2x2 sin iconos con títulos grandes y números centrados */}
      <div className="grid grid-cols-2 gap-3 sm:gap-4 min-w-0">
        {/* Card 1: Mes Actual */}
        <div className="flex flex-col justify-center rounded-[var(--r-xl)] bg-[color:var(--sidebar-bg)] p-4 sm:p-5 min-w-0 min-h-[135px] sm:min-h-[155px] gap-2">
          <div>
            <h3 className="font-bold text-xl text-[color:var(--fg)]">Mes Actual</h3>
            <p className="text-xs text-[color:var(--fg-muted)] mt-0.5">Vendido y confirmado</p>
          </div>
          {vendidoEsteMes === null ? (
            <SinTotal />
          ) : (
            <p className={cn(tamanoDelTotal(vendidoEsteMes), "sm:text-4xl font-heading font-extrabold text-[color:var(--fg)] tabular-nums")}>
              {vendidoEsteMes}
            </p>
          )}
        </div>

        {/* Card 2: Inventario */}
        <div className="flex flex-col justify-center rounded-[var(--r-xl)] bg-[color:var(--sidebar-bg)] p-4 sm:p-5 min-w-0 min-h-[135px] sm:min-h-[155px] gap-2">
          <div>
            <h3 className="font-bold text-xl text-[color:var(--fg)]">Inventario</h3>
            <p className="text-xs text-[color:var(--fg-muted)] mt-0.5">Publicaciones activas</p>
          </div>
          <p className="text-3xl sm:text-4xl font-heading font-extrabold text-[color:var(--fg)] tabular-nums">
            {activas}
          </p>
        </div>

        {/* Card 3: Reputación */}
        <div className="flex flex-col justify-center rounded-[var(--r-xl)] bg-[color:var(--sidebar-bg)] p-4 sm:p-5 min-w-0 min-h-[135px] sm:min-h-[155px] gap-2">
          <div>
            <h3 className="font-bold text-xl text-[color:var(--fg)]">Reputación</h3>
            <p className="text-xs text-[color:var(--fg-muted)] mt-0.5">Reseñas que has recibido</p>
          </div>
          {sinResenas ? (
            <p className="text-sm font-semibold text-[color:var(--fg)]">Aún sin reseñas</p>
          ) : (
            <div className="space-y-1">
              <p className="text-3xl sm:text-4xl font-heading font-extrabold text-[color:var(--fg)] tabular-nums leading-none">
                {Number(profile?.average_rating ?? 0).toFixed(1)}
              </p>
              <RatingStars
                rating={Number(profile?.average_rating ?? 0)}
                count={Number(profile?.reviews_count ?? 0)}
                size="sm"
                emptyStarClassName="fill-[color:var(--bg-elev-2)] text-[color:var(--bg-elev-2)]"
              />
            </div>
          )}
        </div>

        {/* Card 4: Histórico */}
        <div className="flex flex-col justify-center rounded-[var(--r-xl)] bg-[color:var(--sidebar-bg)] p-4 sm:p-5 min-w-0 min-h-[135px] sm:min-h-[155px] gap-2">
          <div>
            <h3 className="font-bold text-xl text-[color:var(--fg)]">Histórico</h3>
            <p className="text-xs text-[color:var(--fg-muted)] mt-0.5">Ventas totales</p>
          </div>
          {ventasTotales === null ? (
            <SinTotal />
          ) : (
            <p className="text-3xl sm:text-4xl font-heading font-extrabold text-[color:var(--fg)] tabular-nums">
              {ventasTotales}
            </p>
          )}
        </div>
      </div>

      {/* Nivel de Confianza sin iconos */}
      <div className="rounded-[var(--r-xl)] bg-[color:var(--sidebar-bg)] p-5 sm:p-6 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="font-heading font-bold text-base sm:text-lg text-[color:var(--fg)]">Nivel de Confianza</h2>
            <p className="text-xs sm:text-sm text-[color:var(--fg-muted)]">Gana puntos y sube de nivel</p>
          </div>
          <span className="shrink-0 text-xs sm:text-sm font-bold bg-transparent px-3.5 py-1 rounded-full border border-[color:var(--border)] text-[color:var(--fg)]">
            {profile?.trust_points ?? 0} pts
          </span>
        </div>

        <div className="space-y-2 pt-1">
          <div className="h-2.5 bg-[#1E242B] dark:bg-neutral-800 rounded-full overflow-hidden">
            <div
              className="h-full bg-[color:var(--brand)] rounded-full transition-all duration-1000 ease-out"
              style={{ width: `${Math.max(5, progressPercent)}%` }}
            />
          </div>

          <div className="flex items-center justify-between text-xs text-[color:var(--fg-muted)] font-medium">
            <span className="inline-flex items-center gap-1">
              {trustConfig.label}
              {verificada && <> · <SelloVerificado className="h-3.5 w-3.5" nombre={null} /> Verificado</>}
            </span>
            {nextLevel ? (
              <span>
                Faltan <strong className="text-[color:var(--fg)]">{nextLevelPoints - (profile?.trust_points ?? 0)} pts</strong> para <span className="capitalize text-[color:var(--fg)]">{nextLevel[1].label}</span>
              </span>
            ) : (
              <span className="text-[color:var(--trust-gold)] font-bold">¡Nivel Máximo!</span>
            )}
          </div>
        </div>

        <ComoGanoPuntos verificada={verificada} />
      </div>

      {/* Acciones */}
      <div className="space-y-3">
        <h2 className="font-heading font-bold text-base sm:text-lg text-[color:var(--fg)]">Acciones</h2>
        <Link
          href="/seller/reviews"
          className="flex items-center justify-between gap-4 rounded-[var(--r-xl)] bg-[color:var(--sidebar-bg)] p-4 sm:p-5 transition-opacity hover:opacity-90 group"
        >
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="w-10 h-10 rounded-full bg-[color:var(--bg-elev-2)] flex items-center justify-center shrink-0">
              <Star className="w-5 h-5 text-[color:var(--fg)] stroke-[1.8]" />
            </div>
            <div className="min-w-0">
              <h3 className="font-semibold text-sm text-[color:var(--fg)] truncate">
                Califica a tus compradores
              </h3>
              <p className="text-xs text-[color:var(--fg-muted)] truncate mt-0.5">
                {pendingReviews === 0
                  ? "Estás al día con tus calificaciones."
                  : pendingReviews === 1
                    ? "Tienes una venta sin calificar."
                    : `Tienes ${pendingReviews} ventas sin calificar.`}
              </p>
            </div>
          </div>
          <ChevronRight className="w-5 h-5 text-[color:var(--fg-muted)] shrink-0 transition-transform group-hover:translate-x-0.5" />
        </Link>
      </div>
    </div>
  );
}
