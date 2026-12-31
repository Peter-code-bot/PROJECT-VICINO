"use client";

import { Suspense, useEffect, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
import { HomeCategoryOrder } from "@/components/home/home-category-order";
import { GuestAuthCta } from "@/components/home/guest-auth-cta";

import { universitySearchUrl } from "@/lib/university";
import Link from "@/components/auth/auth-link";
import { FueraDeTuZona } from "@/components/home/fuera-de-tu-zona";
import { ElegirZona } from "@/components/home/hoja-de-zona";
import { ProductCarousel } from "@/components/home/product-carousel";
import { MasProductos } from "@/components/home/mas-productos";
import { LocationBar } from "@/components/shared/location-bar";
import { LocationMapPreview } from "@/components/map/location-map-preview";
import { CATEGORIES } from "@vicino/shared";
import { HomeTabs, type HomeFeed } from "@/components/home/home-tabs";
import { bajarPestana, PestanaDelServidor, type Descarga } from "@/components/home/pestana-diferida";
import { UNIVERSITY_COLORS, getContrastYIQ } from "@/lib/utils";
import { catalogFailure } from "@/lib/catalogo/estado-consulta";
import { CatalogQueryState } from "@/components/shared/catalog-query-state";
import { GraduationCap, ArrowRight, MapPin } from "lucide-react";

import { leerEstadoCuota } from "@/lib/comunidades/tipos";
import { SessionScroll, useSessionData, useLocationScope, DataRetry, type SessionSeed } from "@/components/layout/session-data-provider";
import { homeSessionKey } from "@/lib/session-scope";
import { RADIUS_MAX_METERS } from "@/lib/geo/radius";
import { SkeletonRejilla } from "@/components/shared/loading-skeletons";
// Solo el tipo: el modulo es server-only y este componente es de cliente.
import type { HomeSessionValue } from "@/lib/home-session-data";
import { RECIENTES_A_LA_VISTA } from "@/lib/publicaciones/repartir-por-cuenta";

// Cada pestaña baja su codigo cuando toca: juntas pesaban 150 kB que «Para ti» no usa. Next solo puede
// adelantar la que ya viene en el HTML si el import() esta escrito dentro de dynamic(); por eso cada
// descarga se apunta ahi mismo, para poder empezarla al tocar la pestaña.
type Descargas = Partial<Record<HomeFeed, Descarga>>;
const conCuenta: Descargas = {};
const sinCuenta: Descargas = {};
const SiguiendoFeed = dynamic(conCuenta.following = sinCuenta.following = bajarPestana(() => import("@/components/home/siguiendo-feed").then((m) => m.SiguiendoFeed)));
const SolicitudesFeed = dynamic(conCuenta.solicitudes = bajarPestana(() => import("@/components/solicitudes/solicitudes-feed").then((m) => m.SolicitudesFeed)));
const ComunidadesFeed = dynamic(conCuenta.comunidades = bajarPestana(() => import("@/components/comunidades/comunidades-feed").then((m) => m.ComunidadesFeed)));
const GuestRequestsFeed = dynamic(sinCuenta.solicitudes = bajarPestana(() => import("@/components/home/guest-home-feeds").then((m) => m.GuestRequestsFeed)));
const GuestCommunitiesFeed = dynamic(sinCuenta.comunidades = bajarPestana(() => import("@/components/home/guest-home-feeds").then((m) => m.GuestCommunitiesFeed)));

/**
 * La misma tabla que aplica getHomeSession en el servidor: cualquier valor
 * que no sea una pestaña conocida cae en «Para ti». Si el esqueleto
 * encendiera otra pestaña que la que el servidor va a pintar, el tab activo
 * saltaria al llegar los datos.
 */
function feedDesdeParametro(feed: string | null): HomeFeed {
  return feed === "following" || feed === "solicitudes" || feed === "comunidades" ? feed : "parati";
}

export interface HomeSessionProps {
  ranking: ReactNode;
  /**
   * Lo que trajo el render del servidor (page.tsx). loading.tsx no la pasa:
   * entonces se pinta lo que haya en memoria para esta clave, y un esqueleto
   * solo si no hay nada.
   */
  seed?: SessionSeed<HomeSessionValue>;
}

export function HomeSession({ ranking, seed }: HomeSessionProps) {
  const search = useSearchParams();
  const zone = useLocationScope();
  // La misma funcion de clave que usa page.tsx para la semilla. Si el armado
  // divergiera, la semilla quedaria bajo una clave que nadie lee y el cliente
  // volveria a pedir lo que el HTML ya trajo.
  const key = homeSessionKey(search.get("feed"), zone);
  const { data, error, pending, retry, updatedAt, userId } = useSessionData<HomeSessionValue>(key, seed);
  const activeFeed = data?.feed ?? feedDesdeParametro(search.get("feed"));
  const initial = data ?? seed?.value;
  const codigo = (userId ? conCuenta : sinCuenta)[activeFeed];
  // Quien llega desde otra pantalla la ve antes si el codigo baja junto con los datos y no despues.
  useEffect(() => { void codigo?.(); }, [codigo]);
  // La pestaña que el HTML ya traia pintada, mientras no se salga de ella.
  const [enElHtml, setEnElHtml] = useState(zone === "unhydrated" ? data?.feed : undefined);
  if (enElHtml && enElHtml !== data?.feed) setEnElHtml(undefined);
  const esqueleto = <SkeletonRejilla etiqueta="Cargando publicaciones" />;
  // Keep the location controls at a stable keyed position while data is
  // invalidated/refetched. Auto-applying a zone must not unmount its open sheet.
  const tabs = <HomeTabs key="home-tabs" active={activeFeed} onSelect={(feed) => void (userId ? conCuenta : sinCuenta)[feed]?.()} />;
  // El margen de abajo compensa el relleno de arriba: lo que sigue baja un renglón, no más. A 13 px cabe en uno solo desde 360 px.
  const queEsVicino = userId ? null : (
    <p key="home-que-es" className="px-4 pt-2 -mb-2 text-[13px] leading-5 text-fg-muted">VICINO: compra, vende y conoce gente de tu zona</p>
  );
  const locationPreview = activeFeed === "parati" ? (
    <section key="home-location" className="px-4 pt-4 pb-4"><div className="mx-auto max-w-7xl">
      <LocationMapPreview initialPosition={initial?.userLat != null && initial?.userLng != null ? { lat: initial.userLat, lng: initial.userLng } : null} viewerScope={initial?.user?.id ?? "guest"} conLaPagina={!!seed} />
    </div></section>
  ) : null;
  if (!data) {
    // Sin datos en memoria ni semilla (primera visita, pintada desde
    // loading.tsx; o memoria vaciada): las pestañas ya responden y el
    // esqueleto tiene la forma de la rejilla que viene, con el mismo
    // contenedor que el render completo para que nada salte al llegar.
    return (
      <div className="w-full min-w-0 min-h-screen">
        {tabs}
        {queEsVicino}
        {locationPreview}
        {error ? <div className="px-4 py-6"><DataRetry error={error} retry={retry} /></div> : esqueleto}
      </div>
    );
  }
  const { feed, userLat, userLng, validRadius, hasLocation, viewerIsVendedor, viewerUniversity, universityProducts, universityFailure, universityCarousels, universityPoolTruncated, all, categoryCarousels, masProductosInitialCursor, feedRpcFailed, feedResultado, cercaDeTiResultado, fueraDeTuZona, showGeoEmptyState, comunidades, guestPreview, user } = data;
  const subTabComunidades = search.get("tab") === "mias" ? "mias" : search.get("tab") === "descubrir" ? "descubrir" : "muro";
  const firstSelectedCategory = (search.get("cats") ?? "").split(",").find(slug => categoryCarousels.some(([available]) => available === slug));
  // Con esta marca se mide cuanto tarda en verse: la de una pestaña que baja aparte va con ella, no con su esqueleto.
  const marca = { "data-navigation-kind": "home", "data-navigation-ready": `home:${search.toString()}:${updatedAt}` };
  const pestana = <div {...marca}>{feed === "solicitudes" ? (
    /* ─── SOLICITUDES FEED ─────────────────────────────── */
    <div className="pt-4">
      {!user ? <GuestRequestsFeed preview={guestPreview?.kind === "solicitudes" ? guestPreview : null} /> : <SolicitudesFeed
        userLat={userLat}
        userLng={userLng}
        radiusMeters={validRadius}
        userId={user?.id ?? null}
        esVendedor={viewerIsVendedor}
      />}
    </div>
  ) : feed === "comunidades" ? (
    /* ─── COMUNIDADES FEED ─────────────────────────────── */
    <div className="pt-3">
      {!user ? <GuestCommunitiesFeed preview={guestPreview?.kind === "comunidades" ? guestPreview : null} activeTab={subTabComunidades} /> : <ComunidadesFeed
        key={user.id}
        user={comunidades?.user ?? null}
        userLat={userLat}
        userLng={userLng}
        initialTab={subTabComunidades}
        muro={comunidades?.muro ?? { posts: [], cursor: null }}
        mias={comunidades?.mias ?? []}
        misSolicitudes={comunidades?.misSolicitudes ?? []}
        cercanas={comunidades?.cercanas ?? null}
        cuota={comunidades?.cuota ?? leerEstadoCuota(null)}
        errores={comunidades?.errores}
        pidiendo={pending}
      />}
    </div>
  ) : feed === "following" ? <SiguiendoFeed data={data} /> : null}</div>;
  return (
    <div {...(feed === "parati" ? marca : null)} className="w-full min-w-0 min-h-screen">
      <SessionScroll key="home-scroll" route="/" scope={`${key}:${search.toString()}`} />
      {tabs}
      {queEsVicino}
      {locationPreview}
      <DataRetry error={error} retry={retry} />

      {feed === "parati" ? (
        <>
          <GuestAuthCta destino={`/${search.size ? `?${search}` : ""}`} />

          <HomeCategoryOrder
            viewerUniversity={viewerUniversity}
            // Modo campus combinado con otra categoria: solo publicaciones de
            // la universidad de esa categoria (interseccion), nunca la fila
            // general. Mismo marcado que las filas de categoria.
            universityRows={universityCarousels.map(([slug, ps]) => ({
              slug,
              content: (
                  <section key={slug}>
                    <div className="mb-3">
                      <div className="text-[10.5px] font-bold uppercase tracking-[0.12em] text-brand-texto">
                        {viewerUniversity}
                      </div>
                      <div className="mt-0.5 flex items-center justify-between">
                        <h2 className="font-heading text-xl font-bold text-[color:var(--fg)]">
                          {CATEGORIES.find(c => c.slug === slug)?.name ?? slug}
                        </h2>
                        <Link
                          href={universitySearchUrl(slug)}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-brand-texto transition-colors hover:underline"
                        >
                          Ver todo
                          <ArrowRight className="h-3 w-3" />
                        </Link>
                      </div>
                    </div>
                    <ProductCarousel fila={`universidad-${slug}`} metricSurface="inicio" products={ps} />
                  </section>
              ),
            }))}
            // Sin publicaciones o con fallo, el modo campus lo dice en vez de
            // quedar en blanco o volver al catalogo general.
            universityTruncated={universityPoolTruncated}
            universityState={!viewerUniversity ? null : universityFailure ? (
              <section className="px-4 pb-8"><CatalogQueryState failure={universityFailure} section="las publicaciones de tu universidad" /></section>
            ) : universityProducts.length === 0 ? (
              <section className="px-4 pb-8"><p role="status" className="text-sm text-fg-muted">Aún no hay publicaciones de {viewerUniversity}.</p></section>
            ) : null}
            rows={categoryCarousels.map(([slug, ps]) => ({
              slug,
              name: CATEGORIES.find(c => c.slug === slug)?.name ?? slug,
              content: (
                  <section key={slug}>
                    <div className="mb-3 flex items-center justify-between">
                      <h2 className="font-heading text-xl font-bold text-[color:var(--fg)]">
                        {CATEGORIES.find(c => c.slug === slug)?.name ?? slug}
                      </h2>
                      <Link
                        href={`/buscar?category=${slug}`}
                        className="inline-flex items-center gap-1 text-xs font-semibold text-brand-texto transition-colors hover:underline"
                      >
                        Ver más
                        <ArrowRight className="h-3 w-3" />
                      </Link>
                    </div>
                    <ProductCarousel fila={slug} metricSurface="inicio" products={ps.slice(0, 20)} priorityFirstItem={slug === firstSelectedCategory} />
                  </section>
              ),
            }))}
            intro={ranking}
            university={<>
          {/* ─── TU UNIVERSIDAD (Exclusivo) ───────────────────────── */}
          {viewerUniversity && universityProducts.length > 0 && (
            <section className="px-4 pb-4 mt-4">
              <div 
                className="max-w-7xl mx-auto rounded-[var(--r-xl)] border p-4 shadow-sm"
                style={{ 
                  backgroundColor: UNIVERSITY_COLORS[viewerUniversity] || "#0ea5e9",
                  borderColor: UNIVERSITY_COLORS[viewerUniversity] || "#0ea5e9"
                }}
              >
                <div className="mb-3">
                  <div 
                    className="text-[10.5px] font-bold uppercase tracking-[0.12em] flex items-center gap-1.5 opacity-90"
                    style={{ color: getContrastYIQ(UNIVERSITY_COLORS[viewerUniversity] || "#0ea5e9") }}
                  >
                    <GraduationCap className="w-3.5 h-3.5" /> Comunidad Universitaria
                  </div>
                  <div className="mt-0.5 flex items-center justify-between">
                    <h2 
                      className="font-heading text-xl font-bold"
                      style={{ color: getContrastYIQ(UNIVERSITY_COLORS[viewerUniversity] || "#0ea5e9") }}
                    >
                      Lo mejor en tu universidad
                    </h2>
                    <Link
                      href="/buscar?category=universidad"
                      id="university-see-all"
                      className="inline-flex items-center gap-1 text-xs font-semibold opacity-90 transition-opacity hover:opacity-100"
                      style={{ color: getContrastYIQ(UNIVERSITY_COLORS[viewerUniversity] || "#0ea5e9") }}
                    >
                      Ver todo
                      <ArrowRight className="h-3 w-3" />
                    </Link>
                  </div>
                </div>
                <ProductCarousel fila="tu-universidad" metricSurface="inicio" products={universityProducts} />
              </div>
            </section>
          )}

            </>}
            afterIntro={<>
          {/* ─── CERCA DE TI (geo island) ───────────────────────── */}
          <section className="px-4 pb-6 mt-2">
            <div className="max-w-7xl mx-auto">
              <LocationBar
                productosIniciales={cercaDeTiResultado.products}
                  initialFailure={cercaDeTiResultado.error ? catalogFailure(cercaDeTiResultado) : null}
                hayUbicacionEnServidor={hasLocation}
                managed
              />
            </div>
          </section>

            </>}
            recent={<>
              {/* Recientes */}
              <section>
                <div className="mb-3">
                  <div className="flex items-center justify-between">
                    <h2 className="font-heading text-xl font-bold text-[color:var(--fg)]">
                      Recientes
                    </h2>
                    <Link
                      href="/buscar?sort=newest"
                      id="home-see-all-products"
                      className="inline-flex items-center gap-1 text-xs font-semibold text-brand-texto transition-colors hover:underline"
                    >
                      Ver más
                      <ArrowRight className="h-3 w-3" />
                    </Link>
                  </div>
                </div>
                {/* P5.1: priorityFirstItem activa el priority/fetchPriority=high
                    en la primera card del carousel Recientes (infra de A3.3).
                    Es el candidato LCP del feed Para ti -- las cards arriba
                    (ZoneCard + Categories + RankingsStrip + ...) son texto/SVG.
                    Cero costo si el LCP termina siendo otro elemento. */}
                <ProductCarousel fila="recientes" metricSurface="inicio" products={all.slice(0, RECIENTES_A_LA_VISTA)} priorityFirstItem={!firstSelectedCategory} />
              </section>

            </>}
            tail={
              <MasProductos
                key={masProductosInitialCursor ?? "empty"}
                initialCursor={masProductosInitialCursor}
                lat={!feedRpcFailed ? (userLat ?? undefined) : undefined}
                lng={!feedRpcFailed ? (userLng ?? undefined) : undefined}
              />
            }
            empty={feedResultado.failure ? (
              <section className="px-4 pb-8"><CatalogQueryState failure={feedResultado.failure} section="los productos" /></section>
            ) : showGeoEmptyState ? (
            /* ─── EMPTY STATE GEO ─────────────────────────────── */
            <>
            <section className="px-4 pb-8">
              <div className={`px-4 text-center ${fueraDeTuZona?.products.length ? "py-6" : "py-20"}`}>
                <div className="mx-auto max-w-sm">
                  <div className="relative mx-auto mb-6 h-24 w-24">
                    <div className="absolute inset-0 rotate-6 rounded-3xl bg-muted" />
                    <div className="absolute inset-0 -rotate-3 rounded-3xl bg-muted" />
                    <div className="relative flex h-24 w-24 items-center justify-center rounded-3xl bg-foreground text-background">
                      <MapPin className="w-10 h-10" />
                    </div>
                  </div>
                  <h3 className="mb-2 font-heading text-xl font-bold text-[color:var(--fg)]">
                    No hay vendedores cerca de ti
                  </h3>
                  <p className="mb-6 text-sm leading-relaxed text-[color:var(--fg-muted)]">
                    {validRadius >= RADIUS_MAX_METERS ? "Elige otra zona para ver más publicaciones." : "Elige otra zona o amplía la distancia para ver más publicaciones."}
                  </p>
                  <ElegirZona>Cambiar zona o distancia</ElegirZona>
                </div>
              </div>
            </section>
            {/* Lo guardado por una versión anterior no lo trae. */}
            <FueraDeTuZona resultado={fueraDeTuZona} />
            </>
          ) : (
            /* ─── EMPTY STATE ─────────────────────────────── */
            <section className="px-4 pb-8">
              <div className="px-4 py-20 text-center">
                <div className="mx-auto max-w-sm">
                  <div className="relative mx-auto mb-6 h-24 w-24">
                    <div className="absolute inset-0 rotate-6 rounded-3xl bg-muted" />
                    <div className="absolute inset-0 -rotate-3 rounded-3xl bg-muted" />
                    <div className="relative flex h-24 w-24 items-center justify-center rounded-3xl bg-foreground">
                      <span className="text-4xl">🏪</span>
                    </div>
                  </div>
                  <h3 className="mb-2 font-heading text-xl font-bold text-[color:var(--fg)]">
                    Bienvenido a VICINO
                  </h3>
                  <p className="mb-6 text-sm leading-relaxed text-[color:var(--fg-muted)]">
                    Tu mercado de confianza. Aún no hay productos publicados.
                    ¡Sé el primero en vender!
                  </p>
                  {viewerIsVendedor && (
                    <Link
                      href="/vender"
                      id="cta-publish"
                      className="inline-flex items-center gap-2 rounded-xl bg-[color:var(--brand)] px-6 py-3 font-semibold text-white shadow-[var(--shadow-glow)] transition-all duration-200 hover:bg-[color:var(--brand-dark)] active:scale-[0.97]"
                    >
                      Publicar
                      <ArrowRight className="h-4 w-4" />
                    </Link>
                  )}
                </div>
              </div>
            </section>
          )}
          />
        </>
      ) : feed === enElHtml
        ? <PestanaDelServidor bajar={codigo}>{pestana}</PestanaDelServidor>
        : <Suspense key={feed} fallback={esqueleto}>{pestana}</Suspense>}
    </div>
  );
}
