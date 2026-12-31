import { redirect } from "next/navigation";
import Link from "next/link";
import * as Sentry from "@sentry/nextjs";
import { createClient } from "@/lib/supabase/server";
import { catalogFailure } from "@/lib/catalogo/estado-consulta";
import { AvisoEnRevision } from "@/components/shared/aviso-en-revision";
import { CatalogQueryState } from "@/components/shared/catalog-query-state";
import { cuentaEnRevision } from "@/lib/perfil/cuenta-en-revision";
import { primaryCategorySlug } from "@vicino/shared";
import { priceFallbackLabel } from "@/lib/price-mode";
import { leerUnidadesDePrecio } from "@/lib/precio/leer-unidades";
import { precioConUnidad } from "@/lib/precio/unidad-del-precio";
import { ListingActions } from "./listing-actions";
import { Plus } from "lucide-react";

export const metadata = { title: "Mis publicaciones" };

/** Una disponible no necesita letrero. */
const LETRERO: Record<string, string | undefined> = { pausado: "En pausa", agotado: "Agotada", borrador: "Borrador" };

export default async function ListingsPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  // MP#08 #4 Fase 1B: SELECT incluye product_categories embed (solo slug)
  // para derivar el segmento de href via primaryCategorySlug. Sin nombre
  // porque este listing no muestra label de categoria (solo el href).
  const [{ data: products, error: productsError }, todaLaCuenta] = await Promise.all([
    supabase
      .from("products_services")
      .select("id, titulo, tipo, precio, modo_precio, estatus, is_hidden, categoria, slug, ventas_count, created_at, product_categories(is_primary, categories(slug))")
      .eq("creador_id", user.id)
      .neq("estatus", "eliminado")
      .order("created_at", { ascending: false }),
    cuentaEnRevision(supabase, user.id),
  ]);

  // Un fallo no es «Sin publicaciones»: quien vende creeria que las perdio.
  if (productsError) Sentry.captureException(productsError, { tags: { surface: "mis-publicaciones" } });
  const unidades = await leerUnidadesDePrecio(supabase, (products ?? []).map((p) => p.id));

  return (
    <div className="space-y-6 min-w-0">
      <div className="flex items-center justify-between gap-3 min-w-0">
        <h1 className="text-xl font-bold truncate min-w-0">Mis publicaciones</h1>
        {/* ?from= explicito: el registro del origen de /vender vive en el
            layout de (marketplace) y /seller tiene el suyo, asi que sin esto
            «Volver» mandaba a la ultima pantalla del marketplace (E2E-S01). */}
        <Link
          href="/vender?from=%2Fseller%2Flistings"
          className="shrink-0 rounded-xl bg-[#4A7970] w-10 h-10 flex items-center justify-center text-white hover:opacity-90 active:scale-95 transition-all shadow-xs"
          title="Publicar nuevo"
          aria-label="Publicar nuevo"
        >
          <Plus className="w-5 h-5 stroke-[2.5]" />
        </Link>
      </div>

      {todaLaCuenta && <AvisoEnRevision de="cuenta" />}

      {productsError ? (
        <CatalogQueryState failure={catalogFailure(productsError)} section="tus publicaciones" />
      ) : products && products.length > 0 ? (
        <div className="space-y-3">
          {products.map((p) => {
            const estatus = p.estatus;
            if (estatus === null) return null;
            const vendidas = p.ventas_count ?? 0;
            const ruta = `/${primaryCategorySlug(p.product_categories) ?? p.categoria}/${p.slug}`;

            return (
              <div
                key={p.id}
                className="rounded-2xl bg-[color:var(--sidebar-bg)] p-4 sm:p-5 flex flex-row flex-wrap items-center justify-between gap-4 overflow-hidden min-w-0 shadow-[0_8px_24px_rgba(0,0,0,0.07),0_2px_6px_rgba(0,0,0,0.04)] transition-shadow"
              >
                <div className="flex flex-1 flex-col min-w-0 space-y-1">
                  <Link
                    href={ruta}
                    className="font-bold text-sm sm:text-base text-[color:var(--fg)] hover:underline line-clamp-2 break-words uppercase tracking-wide"
                  >
                    {p.titulo}
                  </Link>
                  <div className="flex items-center gap-2 text-xs text-[color:var(--fg-muted)] font-medium">
                    <span className="font-semibold text-[color:var(--fg)]">
                      {precioConUnidad(p.precio, unidades.get(p.id)) ?? priceFallbackLabel(p.modo_precio)}
                    </span>
                    {p.created_at && (
                      <>
                        <span className="text-neutral-400 dark:text-neutral-600">|</span>
                        <span>
                          {new Date(p.created_at).toLocaleDateString("es-MX", {
                            day: "2-digit",
                            month: "2-digit",
                            year: "2-digit",
                            timeZone: "America/Mexico_City",
                          })}
                        </span>
                      </>
                    )}
                  </div>
                  {(LETRERO[estatus] || vendidas > 0) && (
                    <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-[color:var(--fg-muted)]">
                      {LETRERO[estatus] && (
                        <span className="rounded-[var(--r-pill)] bg-[color:var(--bg-elev-2)] px-2 py-0.5 font-semibold text-[color:var(--fg)]">
                          {LETRERO[estatus]}
                        </span>
                      )}
                      {vendidas > 0 && <span>{vendidas === 1 ? "1 vendida" : `${vendidas} vendidas`}</span>}
                    </div>
                  )}
                </div>
                <div className="shrink-0 pl-2">
                  <ListingActions id={p.id} estatus={estatus} enRevision={todaLaCuenta || p.is_hidden} tipo={p.tipo} ruta={ruta} />
                </div>
                {p.is_hidden && !todaLaCuenta && <AvisoEnRevision className="basis-full" />}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="text-center py-12 space-y-2">
          <p className="text-4xl">📦</p>
          <p className="font-medium">Sin publicaciones</p>
          <p className="text-sm text-[color:var(--fg-muted)]">
            Publica tu primer producto o servicio
          </p>
          <Link
            href="/vender?from=%2Fseller%2Flistings"
            className="mt-2 inline-flex min-h-11 items-center justify-center rounded-[var(--r-pill)] bg-[color:var(--fg)] px-5 text-sm font-semibold text-[color:var(--bg)] transition-opacity hover:opacity-90"
          >
            Publicar
          </Link>
        </div>
      )}
    </div>
  );
}
