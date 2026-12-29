import { publicProfileName } from "@vicino/shared";
import * as Sentry from "@sentry/nextjs";
import { UserAvatar } from "@/components/ui/user-avatar";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { ProductCard } from "@/components/product/product-card";
import { SearchFilters } from "./search-filters";
import { SinResultados } from "@/components/buscar/sin-resultados";
import { buscarCategorias, CATEGORIES, normalizeCardCategories } from "@vicino/shared";
import type { TrustLevel } from "@vicino/shared";
import { ChevronLeft, ChevronRight, Star } from "lucide-react";
import { parseRadiusCookie } from "@/lib/geo/radius";
import { parseCoordinates } from "@/lib/geo/location-storage";
import { direccionConPuntoRedondeado, ponerPunto, puntoDeDireccion } from "@/lib/geo/punto-en-direccion";
import { ordenDeBusqueda } from "@/lib/geo/orden-por-cercania";
import { buscarPublicaciones } from "@/lib/catalogo/buscar-publicaciones";
import { catalogFailure, type CatalogFailure } from "@/lib/catalogo/estado-consulta";
import { CatalogQueryState } from "@/components/shared/catalog-query-state";
import { SelloVerificado } from "@/components/shared/sello-verificado";
import { UNIVERSITY_CATEGORY } from "@/lib/university";
import { getViewerUniversity, getUniversitySellerIds } from "@/lib/university-data";
import { usuarioOInvitado } from "@/lib/session-auth";
import { leerUnidadesDePrecio } from "@/lib/precio/leer-unidades";
import { esSuId, filtroDePersonas } from "@/lib/perfil/filtro-de-personas";

const PAGE_SIZE = 20;
/** Los vendedores que se enseñan arriba de los resultados. */
const VENDEDORES_A_LA_VISTA = 4;
/**
 * De cuantos que coinciden salen esos cuatro: entre ellos se busca a quien tiene
 * justo ese ID y, en modo universidad, a los de la propia.
 */
const VENDEDORES_QUE_COINCIDEN = 100;

/** lat/lng de la URL (boton «Cerca»), validados y con los decimales de una direccion. */
function latLngDeUrl(a?: string, b?: string): { lat: number; lng: number } | null {
  if (!a || !b) return null;
  const point = parseCoordinates(`${a},${b}`);
  return point && puntoDeDireccion(point);
}

interface Props {
  searchParams: Promise<{
    q?: string;
    category?: string;
    /** Solo en modo universidad: estrecha a una categoria (Ver todo de Home). */
    subcategory?: string;
    price_min?: string;
    price_max?: string;
    tipo?: string;
    sort?: string;
    page?: string;
    /** Del boton «Cerca»: ubicacion explicita, gana a la cookie mientras este en la URL. */
    lat?: string;
    lng?: string;
    radio?: string;
  }>;
}

export const metadata = {
  title: "Buscar",
};

export default async function SearchPage({ searchParams }: Props) {
  const params = await searchParams;
  const redondeada = direccionConPuntoRedondeado("/buscar", params);
  if (redondeada) redirect(redondeada);
  const supabase = await createClient();
  const universityOnly = params.category === UNIVERSITY_CATEGORY;
  // En modo universidad, ?subcategory= estrecha a una categoria: es el
  // "Ver todo" de cada fila universitaria de Home, que antes perdia la
  // categoria. Solo slugs canonicos; se SUMA a la restriccion por vendedores
  // de la universidad (nunca la amplia). Fuera de ese modo no aplica.
  const subcategoriaUniversidad =
    universityOnly &&
    params.subcategory &&
    params.subcategory !== UNIVERSITY_CATEGORY &&
    CATEGORIES.some((c) => c.slug === params.subcategory)
      ? params.subcategory
      : undefined;
  const categoriaFiltro = universityOnly ? subcategoriaUniversidad : params.category;
  let viewerUniversity: string | null = null;
  let universitySellerIds: string[] = [];
  let universityFailure: CatalogFailure | null = null;
  try {
    const user = await usuarioOInvitado(supabase);
    if (user) viewerUniversity = await getViewerUniversity(supabase, user.id);
    if (universityOnly && viewerUniversity) {
      universitySellerIds = await getUniversitySellerIds(viewerUniversity);
    }
  } catch (error) {
    universityFailure = catalogFailure(error);
    Sentry.captureException(error, { tags: { surface: "buscar", query: "university" } });
  }
  
  const cookieStore = await cookies();
  const locationCookie = cookieStore.get("vicino_location")?.value;
  const radiusCookie = cookieStore.get("vicino_radius")?.value;

  // Una sola variable para la ubicacion: el par lat/lng solo vale completo, y
  // asi viaja entero en `zona`.
  let userLocation = locationCookie ? parseCoordinates(locationCookie) : null;

  // El boton «Cerca» escribe lat/lng/radio en la URL, y la pagina los ignoraba
  // desde el merge ccb0e00 (abril): pedia el permiso de ubicacion y la lista no
  // cambiaba. Es una accion explicita, asi que gana a la cookie mientras este en
  // la URL; «Quitar filtro de ubicación» los borra y vuelve la de la cookie.
  const ubicacionDeUrl = latLngDeUrl(params.lat, params.lng);
  if (ubicacionDeUrl) userLocation = ubicacionDeUrl;

  // Antes: `radiusCookie ? Math.min(Math.max(parseInt(...)))` — comprobaba que
  // la cookie existiera, no que fuera un numero, asi que una corrupta daba NaN
  // y viajaba hasta el RPC.
  const validRadius = parseRadiusCookie(ubicacionDeUrl ? params.radio : radiusCookie);
  const orden = ordenDeBusqueda(params.sort, userLocation !== null);

  const currentPage = Math.max(1, Math.trunc(Number(params.page)) || 1);
  const offset = (currentPage - 1) * PAGE_SIZE;

  // F10: derive the topUsers element type from the actual SELECT shape so
  // there's no manual type that could diverge. Reutilizamos esta fabrica en
  // la ejecucion real para mantener una sola definicion sin variables sin uso.
  const consultaSellers = () =>
    supabase
      .from("profiles")
      .select("id, username, nombre, avatar_url:foto, is_verified, average_rating, reviews_count, es_vendedor, seller_type, nombre_negocio")
      .throwOnError();
  type Seller = NonNullable<Awaited<ReturnType<typeof consultaSellers>>["data"]>[number];

  let topUsers: Seller[] = [];
  let sellersFailure: CatalogFailure | null = null;

  if (params.q) {
    const texto = params.q;
    // Buscamos vendedores que coincidan con la búsqueda (ignorando acentos)
    //
    // Se piden mas de los que se enseñan: quien tiene justo ese ID puede no venir
    // entre los cuatro primeros. Y con orden fijo, para que no cambien de una
    // pagina a otra: primero quien vende, y luego como en /buscar/usuarios.
    try {
    const { data: sellers, error: sellersError } = await consultaSellers()
      .or(filtroDePersonas(texto))
      .order("es_vendedor", { ascending: false, nullsFirst: false })
      .order("average_rating", { ascending: false, nullsFirst: false })
      .order("id", { ascending: true })
      .limit(VENDEDORES_QUE_COINCIDEN);

    // El error se reporta en vez de descartarse. Esta consulta pedia una
    // columna avatar_url que no existe en profiles (es foto), asi que
    // PostgREST devolvia 42703, data llegaba null y la seccion de
    // vendedores salia vacia SIEMPRE, sin que nada lo dijera.
    if (sellersError) {
      Sentry.captureException(sellersError, {
        tags: { surface: "buscar", query: "sellers" },
      });
    }

    if (sellers) {
      const coinciden = universityOnly ? sellers.filter(s => universitySellerIds.includes(s.id)) : sellers;
      // Quien tiene justo ese ID va primero: es a quien buscan.
      const suId = coinciden.filter((s) => esSuId(texto, s.username));
      topUsers = [...suId, ...coinciden.filter((s) => !suId.includes(s))].slice(0, VENDEDORES_A_LA_VISTA);
    }
    } catch (error) {
      sellersFailure = catalogFailure(error);
      Sentry.captureException(error, { tags: { surface: "buscar", query: "sellers" } });
    }
  }

  const consultaProductos = () =>
    supabase
      .from("products_services")
      .select(`
        id, titulo, precio, imagen_principal, categoria, slug, precio_negociable, modo_precio,
        profiles!inner(nombre, trust_level, is_verified, average_rating, reviews_count, es_vendedor, seller_type, nombre_negocio),
        product_categories(is_primary, categories(slug, nombre))
      `)
      .throwOnError();
  type Producto = NonNullable<Awaited<ReturnType<typeof consultaProductos>>["data"]>[number];

  let products: Producto[] = [];
  let unidades: ReadonlyMap<string, string> = new Map();
  let totalCount = 0;
  let searchFailure: CatalogFailure | null = null;
  let categoriaMedida: string | undefined;
  try {
  if (universityOnly && universityFailure) throw universityFailure;
  // La base filtra, ordena y corta la pagina: con los filtros aplicados aqui, sobre
  // las primeras 300 o 500 de la zona, una que si cumplia podia no salir.
  const [pagina, { data: cat }] = await Promise.all([
    buscarPublicaciones(supabase, params, {
      categoria: categoriaFiltro,
      soloDe: universityOnly ? universitySellerIds : undefined,
      zona: userLocation && { ...userLocation, radio: validRadius },
      orden,
      desde: offset,
      cuantas: PAGE_SIZE,
    }),
    categoriaFiltro
      ? supabase.from("categories").select("activo").throwOnError().eq("slug", categoriaFiltro).maybeSingle()
      : { data: null },
  ]);
  if (cat?.activo) categoriaMedida = categoriaFiltro;

  totalCount = pagina.total;
  if (pagina.ids.length > 0) {
    const [{ data }, deCadaUna] = await Promise.all([
      consultaProductos().in("id", pagina.ids),
      leerUnidadesDePrecio(supabase, pagina.ids),
    ]);
    products = (data ?? []).sort((a, b) => pagina.ids.indexOf(a.id) - pagina.ids.indexOf(b.id));
    unidades = deCadaUna;
  }
  } catch (error) {
    searchFailure = universityOnly && universityFailure ? universityFailure : catalogFailure(error);
    Sentry.captureException(error, { tags: { surface: "buscar", query: "products" } });
  }

  const totalPages = searchFailure ? 0 : Math.ceil(totalCount / PAGE_SIZE);
  // Mas alla de la ultima no hay entre que moverse: SinResultados ofrece volver al principio.
  const conPaginas = totalPages > 1 && currentPage <= totalPages;
  const categoryName = universityOnly
    ? subcategoriaUniversidad
      ? `${CATEGORIES.find((c) => c.slug === subcategoriaUniversidad)?.name ?? subcategoriaUniversidad} de ${viewerUniversity ?? "tu universidad"}`
      : viewerUniversity ?? "Universidad"
    : params.category
    ? CATEGORIES.find((c) => c.slug === params.category)?.name
    : null;

  const escrito = typeof params.q === "string" ? params.q.trim() : "";
  const conFiltros = Boolean(params.category || params.tipo || params.price_min || params.price_max || ubicacionDeUrl);
  const categoriasSugeridas = escrito ? buscarCategorias(escrito).slice(0, 3) : [];

  // Build pagination URL helper
  function pageUrl(page: number) {
    const p = new URLSearchParams();
    if (params.q) p.set("q", params.q);
    if (params.category) p.set("category", params.category);
    if (subcategoriaUniversidad) p.set("subcategory", subcategoriaUniversidad);
    if (params.tipo) p.set("tipo", params.tipo);
    if (params.price_min) p.set("price_min", params.price_min);
    if (params.price_max) p.set("price_max", params.price_max);
    if (params.sort) p.set("sort", params.sort);
    if (ubicacionDeUrl) {
      ponerPunto(p, ubicacionDeUrl);
      if (params.radio) p.set("radio", String(validRadius));
    }
    if (page > 1) p.set("page", String(page));
    return `/buscar?${p.toString()}`;
  }

  return (
    <div data-navigation-kind="search" data-navigation-ready={crypto.randomUUID()}
      data-interaccion-categoria={!searchFailure && currentPage === 1 && (!universityOnly || viewerUniversity) ? categoriaMedida : undefined}
      className="w-full max-w-7xl mx-auto break-words px-4 py-6 space-y-4">
      <SearchFilters
        viewerUniversity={viewerUniversity}
        initialQuery={params.q}
        initialCategory={params.category}
        initialSort={params.sort}
        initialTipo={params.tipo}
        initialPriceMin={params.price_min}
        initialPriceMax={params.price_max}
        initialPosition={userLocation ? { ...userLocation, radius: validRadius } : null}
      />

      {!universityOnly && universityFailure && <CatalogQueryState failure={universityFailure} section="tu universidad" />}
      {universityOnly && !universityFailure && !viewerUniversity && <p role="status" className="text-sm text-fg-muted">Este filtro está disponible cuando tienes una universidad verificada en tu cuenta.</p>}
      {sellersFailure && <CatalogQueryState failure={sellersFailure} section="los vendedores" />}
      {!searchFailure && <div className="flex items-center justify-between gap-3">
        <p className="min-w-0 text-sm text-[color:var(--fg-muted)]">
          <span className="font-semibold text-[color:var(--fg)]">
            {totalCount}
          </span>{" "}
          resultado{totalCount !== 1 ? "s" : ""}
          {params.q && (
            <>
              {" "}para{" "}
              <span className="text-brand-texto">
                &ldquo;{params.q}&rdquo;
              </span>
            </>
          )}
          {categoryName && (
            <>
              {" "}en{" "}
              <span className="text-[color:var(--fg)]">{categoryName}</span>
            </>
          )}
        </p>
        {conPaginas && (
          <p className="shrink-0 text-xs text-[color:var(--fg-dim)]">
            Página {currentPage} de {totalPages}
          </p>
        )}
      </div>}

      {topUsers.length > 0 && currentPage === 1 && (
        <div className="space-y-3 mb-8">
          <h2 className="text-sm font-semibold text-[color:var(--fg)] uppercase tracking-wide">Usuarios encontrados</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {topUsers.map((user) => (
              <Link
                key={user.id}
                href={`/vendedor/${user.id}`}
                className="flex items-center gap-4 p-3 rounded-2xl bg-[color:var(--card-2)] hover:bg-[color:var(--card)] border border-[color:var(--border)] transition-all group"
              >
                {/* Mismo motivo que en /buscar/usuarios: los avatares de
                    Google caducan y <img> dejaba el icono de imagen rota. */}
                <UserAvatar src={user.avatar_url} name={publicProfileName(user, "Usuario")} size="md" className="w-12 h-12" />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1.5">
                    <h3 className="font-semibold text-sm text-[color:var(--fg)] group-hover:text-brand-texto transition-colors truncate">
                      {publicProfileName(user)}
                    </h3>
                    {user.is_verified && <SelloVerificado className="h-3.5 w-3.5 shrink-0" />}
                  </div>
                  <div className="flex items-center gap-1 mt-0.5 text-xs font-medium text-[color:var(--fg)]">
                    <Star className="w-3 h-3 fill-brand-texto text-brand-texto" />
                    <span>{Number(user.average_rating || 0).toFixed(1)}</span>
                    <span className="text-[color:var(--fg-muted)] font-normal">
                      ({user.reviews_count || 0})
                    </span>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-[color:var(--fg-muted)] opacity-0 group-hover:opacity-100 transition-opacity transform group-hover:translate-x-1" />
              </Link>
            ))}
          </div>
        </div>
      )}

      {escrito && !params.category && !searchFailure && products.length > 0 && currentPage === 1 && categoriasSugeridas.length > 0 && (
        <nav aria-label="Categorías relacionadas" className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-[color:var(--fg-muted)]">Categorías relacionadas:</span>
          {categoriasSugeridas.map(({ slug, name }) => (
            <Link
              key={slug}
              href={`/buscar?category=${slug}`}
              className="inline-flex min-h-8 items-center rounded-full bg-[color:var(--brand-tint)] px-3 py-1 text-xs font-semibold text-brand-texto transition-opacity hover:opacity-85"
            >
              {name}
            </Link>
          ))}
        </nav>
      )}

      {searchFailure ? (
        <CatalogQueryState failure={searchFailure} section="los resultados de búsqueda" />
      ) : products.length > 0 ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
          {products.map((product, index) => {
            const profile = Array.isArray(product.profiles)
              ? product.profiles[0]
              : product.profiles;
            return (
              <ProductCard metricSurface={params.category ? "categoria" : "buscar"}
                key={product.id}
                id={product.id}
                titulo={product.titulo}
                // Sin Number(): convertia null en 0 y la tarjeta pintaba
                // "$0" en vez de "Cotización" o "Reservación". La prop ya
                // acepta number | string | null, y PriceDisplay cae al
                // fallback solo cuando de verdad no hay precio.
                precio={product.precio}
                imagen={product.imagen_principal}
                categoria={product.categoria}
                slug={product.slug ?? product.id}
                vendedor={{
                  nombre: publicProfileName(profile, "Vendedor"),
                  trust_level: (profile?.trust_level as TrustLevel) ?? "nuevo",
                  is_verified: profile?.is_verified,
                }}
                rating={Number(profile?.average_rating ?? 0)}
                reviewsCount={Number(profile?.reviews_count ?? 0)}
                precioNegociable={product.precio_negociable ?? false}
                modoPrecio={product.modo_precio}
                unidadPrecio={unidades.get(product.id)}
                categories={normalizeCardCategories(
                  (product as { product_categories?: unknown }).product_categories,
                )}
                priority={index === 0}
              />
            );
          })}
        </div>
      ) : (
        <SinResultados
          texto={escrito}
          radio={userLocation ? validRadius : null}
          sinFiltros={conFiltros ? (escrito ? `/buscar?${new URLSearchParams({ q: escrito })}` : "/buscar") : null}
          primeraPagina={currentPage > 1 ? pageUrl(1) : null}
          sePuedePedir={escrito.length >= 3 && topUsers.length === 0}
          categorias={categoriasSugeridas.map(({ slug, name }) => ({ slug, nombre: name }))}
        />
      )}

      {/* En el teléfono, los lados son solo la flecha: con la palabra, cinco páginas no caben. */}
      {conPaginas && (
        <div className="flex items-center justify-center gap-2 pt-4">
          {currentPage > 1 ? (
            <Link
              href={pageUrl(currentPage - 1)}
              className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-xl bg-[color:var(--card-2)] text-sm sm:min-h-9 sm:px-4 font-semibold text-[color:var(--fg)] shadow-[inset_0_0_0_1px_var(--border)] transition-all hover:shadow-[inset_0_0_0_1px_var(--brand-tint-strong)]"
            >
              <ChevronLeft className="w-4 h-4" />
              <span className="sr-only sm:not-sr-only">Anterior</span>
            </Link>
          ) : (
            <span className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-xl text-sm sm:min-h-9 sm:px-4 font-medium text-[color:var(--fg-dim)] shadow-[inset_0_0_0_1px_var(--border)]">
              <ChevronLeft className="w-4 h-4" />
              <span className="sr-only sm:not-sr-only">Anterior</span>
            </span>
          )}

          <div className="flex gap-1">
            {Array.from({ length: Math.min(totalPages, 5) }, (_, i) => {
              let page: number;
              if (totalPages <= 5) {
                page = i + 1;
              } else if (currentPage <= 3) {
                page = i + 1;
              } else if (currentPage >= totalPages - 2) {
                page = totalPages - 4 + i;
              } else {
                page = currentPage - 2 + i;
              }
              return (
                <Link
                  key={page}
                  href={pageUrl(page)}
                  className={`flex h-9 w-9 items-center justify-center rounded-lg text-sm font-semibold transition-colors ${
                    page === currentPage
                      ? "bg-[color:var(--brand)] text-white shadow-[var(--shadow-glow)]"
                      : "text-[color:var(--fg-muted)] hover:bg-[color:var(--brand-tint)] hover:text-brand-texto"
                  }`}
                  aria-current={page === currentPage ? "page" : undefined}
                >
                  {page}
                </Link>
              );
            })}
          </div>

          {currentPage < totalPages ? (
            <Link
              href={pageUrl(currentPage + 1)}
              className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-xl bg-[color:var(--card-2)] text-sm sm:min-h-9 sm:px-4 font-semibold text-[color:var(--fg)] shadow-[inset_0_0_0_1px_var(--border)] transition-all hover:shadow-[inset_0_0_0_1px_var(--brand-tint-strong)]"
            >
              <span className="sr-only sm:not-sr-only">Siguiente</span>
              <ChevronRight className="w-4 h-4" />
            </Link>
          ) : (
            <span className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-xl text-sm sm:min-h-9 sm:px-4 font-medium text-[color:var(--fg-dim)] shadow-[inset_0_0_0_1px_var(--border)]">
              <span className="sr-only sm:not-sr-only">Siguiente</span>
              <ChevronRight className="w-4 h-4" />
            </span>
          )}
        </div>
      )}
    </div>
  );
}
