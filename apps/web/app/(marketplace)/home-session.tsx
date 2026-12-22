"use client";

import { publicProfileName } from "@vicino/shared";
import type { ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { HomeCategoryOrder } from "@/components/home/home-category-order";
import { GuestAuthCta } from "@/components/home/guest-auth-cta";
import { GuestRequestsFeed, GuestCommunitiesFeed } from "@/components/home/guest-home-feeds";

import { universitySearchUrl } from "@/lib/university";
import Link from "@/components/auth/auth-link";
import { ProductCarousel } from "@/components/home/product-carousel";
import { MasProductos } from "@/components/home/mas-productos";
import { LocationBar } from "@/components/shared/location-bar";
import { LocationMapPreview } from "@/components/map/location-map-preview";
import { CATEGORIES, TrustLevel, primaryCategorySlug, primaryCategoryFull } from "@vicino/shared";
import { HomeTabs, type HomeFeed } from "@/components/home/home-tabs";
import { FollowingRail } from "@/components/home/following-rail";
import { StorePost } from "@/components/home/store-post";
import { SolicitudesFeed } from "@/components/solicitudes/solicitudes-feed";
import { UNIVERSITY_COLORS, getContrastYIQ } from "@/lib/utils";
import { FollowButton } from "@/components/shared/follow-button";
import { catalogFailure } from "@/lib/catalogo/estado-consulta";
import { CatalogQueryState } from "@/components/shared/catalog-query-state";
import {
  GraduationCap,
  ArrowRight,
  Search,
  Heart,
  Store,
  MapPin,
} from "lucide-react";

import { ComunidadesFeed } from "@/components/comunidades/comunidades-feed";
import { leerEstadoCuota } from "@/lib/comunidades/tipos";
import { SessionScroll, useSessionData, useLocationScope, DataRetry, type SessionSeed } from "@/components/layout/session-data-provider";
import { homeSessionKey } from "@/lib/session-scope";
import { SkeletonRejilla } from "@/components/shared/loading-skeletons";
// Solo el tipo: el modulo es server-only y este componente es de cliente.
import type { HomeSessionValue } from "@/lib/home-session-data";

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
  const { data, error, retry, updatedAt } = useSessionData<HomeSessionValue>(key, seed);
  const activeFeed = data?.feed ?? feedDesdeParametro(search.get("feed"));
  const initial = data ?? seed?.value;
  // Keep the location controls at a stable keyed position while data is
  // invalidated/refetched. Auto-applying a zone must not unmount its open sheet.
  const tabs = <HomeTabs key="home-tabs" active={activeFeed} />;
  const locationPreview = activeFeed === "parati" ? (
    <section key="home-location" className="px-4 pt-4 pb-4"><div className="mx-auto max-w-7xl">
      {/* Sin coordenadas en la semilla: el servidor solo dice SI hay zona y la
          vista previa lee el centro de la cookie al hidratar. */}
      <LocationMapPreview hayUbicacionEnServidor={initial?.hasLocation ?? false} viewerScope={initial?.user?.id ?? "guest"} />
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
        {locationPreview}
        {error ? <div className="px-4 py-6"><DataRetry error={error} retry={retry} /></div> : <SkeletonRejilla etiqueta="Cargando publicaciones" />}
      </div>
    );
  }
  const { feed, userLat, userLng, validRadius, hasLocation, viewerIsVendedor, viewerUniversity, universityProducts, universityFailure, universityCarousels, universityPoolTruncated, all, categoryCarousels, masProductosInitialCursor, feedRpcFailed, feedResultado, cercaDeTiResultado, showGeoEmptyState, followingPosts, followedStoresData, noFollows, nearbyStores, comunidades, guestPreview, user } = data;
  const subTabComunidades = search.get("tab") === "mias" ? "mias" : search.get("tab") === "descubrir" ? "descubrir" : "muro";
  const firstSelectedCategory = (search.get("cats") ?? "").split(",").find(slug => categoryCarousels.some(([available]) => available === slug));
  return (
    <div data-navigation-kind="home" data-navigation-ready={`home:${search.toString()}:${updatedAt}`} className="w-full min-w-0 min-h-screen">
      <SessionScroll key="home-scroll" route="/" scope={`${key}:${search.toString()}`} />
      {tabs}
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
                      <div className="text-[10.5px] font-bold uppercase tracking-[0.12em] text-[color:var(--brand-hi)]">
                        {viewerUniversity}
                      </div>
                      <div className="mt-0.5 flex items-center justify-between">
                        <h2 className="font-heading text-xl font-bold text-[color:var(--fg)]">
                          {CATEGORIES.find(c => c.slug === slug)?.name ?? slug}
                        </h2>
                        <Link
                          href={universitySearchUrl(slug)}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-[color:var(--brand-hi)] transition-colors hover:text-[color:var(--brand)]"
                        >
                          Ver todo
                          <ArrowRight className="h-3 w-3" />
                        </Link>
                      </div>
                    </div>
                    <ProductCarousel metricSurface="inicio" products={ps} />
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
                        className="inline-flex items-center gap-1 text-xs font-semibold text-[color:var(--brand-hi)] transition-colors hover:text-[color:var(--brand)]"
                      >
                        Ver más
                        <ArrowRight className="h-3 w-3" />
                      </Link>
                    </div>
                    <ProductCarousel metricSurface="inicio" products={ps.slice(0, 20)} priorityFirstItem={slug === firstSelectedCategory} />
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
                <ProductCarousel metricSurface="inicio" products={universityProducts} />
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
                      href="/buscar"
                      id="home-see-all-products"
                      className="inline-flex items-center gap-1 text-xs font-semibold text-[color:var(--brand-hi)] transition-colors hover:text-[color:var(--brand)]"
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
                <ProductCarousel metricSurface="inicio" products={all.slice(0, 20)} priorityFirstItem={!firstSelectedCategory} />
              </section>

            </>}
            tail={
              <MasProductos
                key={masProductosInitialCursor ?? "empty"}
                initialCursor={masProductosInitialCursor}
                // Solo la decision; el punto lo lee la accion de la cookie en
                // el servidor. Con el feed caido sigue el camino sin zona.
                usarZona={hasLocation && !feedRpcFailed}
              />
            }
            empty={feedResultado.failure ? (
              <section className="px-4 pb-8"><CatalogQueryState failure={feedResultado.failure} section="los productos" /></section>
            ) : showGeoEmptyState ? (
            /* ─── EMPTY STATE GEO ─────────────────────────────── */
            <section className="px-4 pb-8">
              <div className="px-4 py-20 text-center">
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
                    Cambia tu ubicación para explorar otras zonas con más actividad.
                  </p>
                  <Link data-interaccion-control="explorar_mapa"
                    href="/buscar"
                    className="inline-flex items-center gap-2 rounded-xl bg-[color:var(--brand)] px-6 py-3 font-semibold text-white shadow-[var(--shadow-glow)] transition-all duration-200 hover:bg-[color:var(--brand-dark)] active:scale-[0.97]"
                  >
                    Explorar mapa
                    <ArrowRight className="h-4 w-4" />
                  </Link>
                </div>
              </div>
            </section>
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
                      Publicar producto
                      <ArrowRight className="h-4 w-4" />
                    </Link>
                  )}
                </div>
              </div>
            </section>
          )}
          />
        </>
      ) : feed === "solicitudes" ? (
        /* ─── SOLICITUDES FEED ─────────────────────────────── */
        <div className="pt-4">
          {!user ? <GuestRequestsFeed preview={guestPreview?.kind === "solicitudes" ? guestPreview : null} /> : <SolicitudesFeed
            userLat={userLat}
            userLng={userLng}
            radiusMeters={validRadius}
            userId={user?.id ?? null}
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
          />}
        </div>
      ) : (
        /* ─── SIGUIENDO FEED ─────────────────────────────── */
        <div className="max-w-lg mx-auto pb-12">
          {!user ? (
            <div className="px-4 py-20 text-center">
              <div className="mx-auto max-w-sm">
                <div className="relative mx-auto mb-6 h-20 w-20">
                  <div className="absolute inset-0 rotate-6 rounded-[20px] bg-[color:var(--brand-tint)]" />
                  <div className="absolute inset-0 -rotate-3 rounded-[20px] bg-[color:var(--brand-tint)]" />
                  <div className="relative flex h-20 w-20 items-center justify-center rounded-[20px] bg-[color:var(--brand-tint-strong)] shadow-[inset_0_0_0_1px_var(--brand-tint-strong)] text-[color:var(--brand-hi)]">
                    <Store className="w-8 h-8" />
                  </div>
                </div>
                <h3 className="mb-2 font-heading text-xl font-bold text-[color:var(--fg)]">
                  Sigue a tus tiendas favoritas
                </h3>
                <p className="mb-6 text-[14.5px] leading-relaxed text-[color:var(--fg-muted)]">
                  Inicia sesión para ver las novedades de las tiendas que sigues, todo en un solo lugar.
                </p>
                <div className="flex flex-col gap-3">
                  <Link
                    // Era "/ingresar", que NO EXISTE: 404 comprobado en
                    // produccion. La ruta es /login. Lleva ?next= para volver
                    // aqui, que es donde la persona queria estar.
                    href="/login?next=%2F"
                    className="flex items-center justify-center h-12 rounded-xl bg-[color:var(--brand)] font-semibold text-white shadow-[var(--shadow-glow)] transition-all hover:bg-[color:var(--brand-dark)]"
                  >
                    Iniciar sesión
                  </Link>
                  <Link
                    // Era "/registro", que tampoco existe. Es /register.
                    href="/register?next=%2F"
                    className="flex items-center justify-center h-12 rounded-xl bg-[color:var(--card-2)] font-semibold text-[color:var(--fg)] shadow-[inset_0_0_0_1px_var(--border)] transition-colors hover:shadow-[inset_0_0_0_1px_var(--brand-tint-strong)]"
                  >
                    Crear cuenta
                  </Link>
                </div>
                <Link
                  href="/"
                  className="inline-block mt-6 text-sm font-medium text-[color:var(--brand-hi)] hover:text-[color:var(--brand)] transition-colors"
                >
                  Explorar sin cuenta <ArrowRight className="w-3.5 h-3.5 inline ml-1 -mt-0.5" />
                </Link>
              </div>
            </div>
          ) : noFollows ? (
            <div className="px-4 pt-12 pb-6">
              <div className="text-center mb-10">
                <div className="relative mx-auto mb-5 h-16 w-16">
                  <div className="absolute inset-0 rotate-[10deg] rounded-[18px] bg-[color:var(--brand-tint)]" />
                  <div className="relative flex h-16 w-16 items-center justify-center rounded-[18px] bg-[color:var(--brand-tint-strong)] shadow-[inset_0_0_0_1px_var(--brand-tint-strong)] text-[color:var(--brand-hi)]">
                    <Heart className="w-7 h-7" />
                  </div>
                </div>
                <h3 className="mb-2 font-heading text-[22px] font-bold text-[color:var(--fg)]">
                  Aún no sigues a nadie
                </h3>
                <p className="text-[14.5px] leading-relaxed text-[color:var(--fg-muted)]">
                  Cuando sigas tiendas, sus nuevas publicaciones aparecerán aquí, ordenadas por lo más reciente.
                </p>
                <Link
                  href="/buscar"
                  className="mt-6 inline-flex items-center justify-center h-11 px-6 rounded-full bg-[color:var(--brand)] text-[14.5px] font-semibold text-white shadow-[var(--shadow-glow)] transition-all hover:bg-[color:var(--brand-dark)]"
                >
                  <Search className="w-4 h-4 mr-2" />
                  Descubrir tiendas
                </Link>
              </div>

              {nearbyStores.length > 0 && (
                <div className="space-y-4">
                  <h4 className="font-heading font-semibold text-[15px] text-[color:var(--fg)] px-2">
                    Te sugerimos seguir
                  </h4>
                  <div className="bg-[color:var(--card)] rounded-[20px] shadow-[inset_0_0_0_1px_var(--border)] overflow-hidden divide-y divide-[color:var(--border)]">
                    {nearbyStores.map((store) => (
                      <div key={store.id} className="flex items-center gap-3 p-4">
                        <div className="w-12 h-12 rounded-xl bg-[color:var(--bg-elev-2)] flex items-center justify-center overflow-hidden shrink-0">
                          {store.foto ? (
                            <img src={store.foto} alt={publicProfileName(store)} className="w-full h-full object-cover" />
                          ) : (
                            <span className="font-bold text-[color:var(--fg-muted)]">{publicProfileName(store).charAt(0)}</span>
                          )}
                        </div>
                        <div className="flex-1 min-w-0">
                          <Link href={`/vendedor/${store.id}`} data-interaccion="siguiendo_abrir_tienda" className="font-medium text-[color:var(--fg)] truncate block">
                            {publicProfileName(store)}
                          </Link>
                          <div className="text-[13px] text-[color:var(--fg-muted)] mt-0.5">A 2 km de ti</div>
                        </div>
                        <FollowButton storeId={store.id} following={false} size="sm" full={false} />
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div>
              <FollowingRail stores={followedStoresData} />
              
              <div className="px-2 sm:px-4 space-y-4">
                {followingPosts.map((post, index) => {
                  const now = new Date();
                  // created_at admite NULL en la base. Sin fecha no hay
                  // antiguedad que anunciar, asi que la linea "hace X" se
                  // queda vacia: new Date(null) daria el epoch y el post
                  // aparecería como "hace 20000 d".
                  const created = post.created_at ? new Date(post.created_at) : null;
                  const diffHours = created
                    ? Math.floor((now.getTime() - created.getTime()) / (1000 * 60 * 60))
                    : null;
                  const when = diffHours === null ? "" : diffHours < 1 ? "hace poco" : diffHours < 24 ? `hace ${diffHours} h` : `hace ${Math.floor(diffHours/24)} d`;

                  return (
                    <StorePost
                      key={post.id}
                      id={post.id}
                      // La ruta del detalle se arma AQUI, que es donde estan el
                      // slug y la categoria primaria. La tarjeta enlazaba a
                      // /producto/<id>, que no existe: 404 en los TRES enlaces
                      // de cada post. Y sin slug no se enlaza nada, porque el
                      // detalle resuelve solo por slug.
                      href={
                        post.slug
                          ? `/${primaryCategorySlug(post.product_categories) ?? post.categoria}/${post.slug}`
                          : null
                      }
                      storeId={post.creador_id}
                      store={publicProfileName(post.profiles)}
                      storeAvatar={post.profiles.foto}
                      letter={publicProfileName(post.profiles).charAt(0).toUpperCase()}
                      tier={(post.profiles.trust_level as TrustLevel) ?? "nuevo"}
                      cat={
                        // MP#08 #4 Fase 1A: nombre de la primary del pivote.
                        // Fallback al lookup legacy de CATEGORIES por slug TEXT
                        // (sigue vivo hasta Fase 1C/2). "Otro" si nada existe.
                        primaryCategoryFull(post.product_categories)?.nombre
                        ?? CATEGORIES.find((c) => c.slug === post.categoria)?.name
                        ?? "Otro"
                      }
                      when={when}
                      title={post.titulo}
                      price={post.precio}
                      modoPrecio={post.modo_precio}
                      distance="A 2.5 km"
                      rating={post.profiles.average_rating ?? 0}
                      count={post.profiles.reviews_count ?? 0}
                      imgUrl={
                        // imagen_principal es nullable; StorePost expresa la
                        // ausencia de imagen como undefined y ya tiene su
                        // propio placeholder para ese caso.
                        post.imagen_principal ?? undefined
                      }
                      imgLabel={post.titulo}
                      priority={index === 0}
                    />
                  );
                })}
              </div>

              {followingPosts.length === 0 && (
                <div className="py-12 text-center text-[14.5px] font-medium text-[color:var(--fg-muted)] flex items-center justify-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-[color:var(--brand-hi)]" />
                  Estás al día · nada nuevo por ahora
                </div>
              )}
              {followingPosts.length > 0 && (
                <div className="py-8 text-center text-[14px] text-[color:var(--fg-muted)]">
                  Estás al día · nada nuevo por ahora
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
