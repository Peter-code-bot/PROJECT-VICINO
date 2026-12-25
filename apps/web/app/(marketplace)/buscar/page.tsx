import { publicProfileName, quotedFilterValue, searchPattern } from "@vicino/shared";
import * as Sentry from "@sentry/nextjs";
import { UserAvatar } from "@/components/ui/user-avatar";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { cookies } from "next/headers";
import { ProductCard } from "@/components/product/product-card";
import { SearchFilters } from "./search-filters";
import { SinResultados } from "@/components/buscar/sin-resultados";
import { buscarCategorias, CATEGORIES, normalizeCardCategories } from "@vicino/shared";
import type { TrustLevel } from "@vicino/shared";
import { ChevronLeft, ChevronRight, Star } from "lucide-react";
import { parseRadiusCookie } from "@/lib/geo/radius";
import { parseCoordinates } from "@/lib/geo/location-storage";
import { ordenDeBusqueda } from "@/lib/geo/orden-por-cercania";
import { buscarPublicaciones } from "@/lib/catalogo/buscar-publicaciones";
import { catalogFailure, type CatalogFailure } from "@/lib/catalogo/estado-consulta";
import { CatalogQueryState } from "@/components/shared/catalog-query-state";
import { SelloVerificado } from "@/components/shared/sello-verificado";
import { UNIVERSITY_CATEGORY } from "@/lib/university";
import { getViewerUniversity, getUniversitySellerIds } from "@/lib/university-data";
import { usuarioOInvitado } from "@/lib/session-auth";
import { conIdentidad, leerCuentas } from "@/lib/perfil/cuentas-de-publicaciones";
import { leerUnidadesDePrecio } from "@/lib/precio/leer-unidades";
import { esSuId, filtroDePersonas } from "@/lib/perfil/filtro-de-personas";

const PAGE_SIZE = 20;
/** Los vendedores que se enseñan arriba de los resultados. */
const VENDEDORES_A_LA_VISTA = 4;
/**
 * De cuantos vendedores que coinciden se buscan tambien sus publicaciones. Sus
 * ids viajan en la direccion de la consulta, asi que alguno tiene que ser el tope.
 */
const VENDEDORES_QUE_COINCIDEN = 100;

/**
 * lat/lng de la URL (boton «Cerca»), validados y a 4 decimales (~11 m), igual
 * que la tarjeta de activar ubicacion. Misma regla que rankings/page.tsx.
 */
function latLngDeUrl(a?: string, b?: string): { lat: number; lng: number } | null {
  if (!a || !b) return null;
  const point = parseCoordinates(`${a},${b}`);
  if (!point) return null;
  const { lat, lng } = point;
  return { lat: Math.round(lat * 1e4) / 1e4, lng: Math.round(lng * 1e4) / 1e4 };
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

  // Una sola variable para la ubicacion, no dos sueltas mas un booleano. El
  // par lat/lng solo vale completo, y asi el compilador lo sabe: dentro del
  // `if` de abajo las dos coordenadas ya son numeros. Antes el booleano lo
  // sabia el lector y no el compilador, y la llamada al RPC lo afirmaba a
  // mano con dos `!`.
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

  // MP#08 #5c-3: incluimos created_at + ventas_count en el SELECT para que
  // el sortFn de la rama category pueda aplicar los 4 criterios de orden
  // (price_asc/desc, most_sold, default created_at desc) DENTRO de cada
  // tier (primary sorted + secondary sorted, concat). En la rama
  // no-category Postgres usa estas columnas via .order() como siempre.
  const selectFields = `
      id, titulo, precio, imagen_principal, categoria, slug, precio_negociable, modo_precio,
      created_at, ventas_count,
      profiles!inner(nombre, trust_level, is_verified, average_rating, reviews_count, es_vendedor, seller_type, nombre_negocio),
      product_categories(is_primary, categories(slug, nombre))
    `;

  // distance_meters no se pinta: va porque PostgREST solo deja ordenar una funcion
  // por columnas que esten en el SELECT.
  const rpcSelectFields = `
      id, titulo, precio, imagen_principal, categoria, slug, precio_negociable, modo_precio,
      created_at, ventas_count, tipo, distance_meters,
      profiles, product_categories
    `;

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
  // Los tres caminos comparan sin acentos. El RPC lo hace en la base desde
  // 20260826260000, asi que recibe el texto CRUDO: mandarselo mutilado dejo la
  // busqueda en cero. Los otros dos van por PostgREST con searchPattern.
  let sellerIds: string[] = [];

  if (params.q) {
    const texto = params.q;
    // Buscamos vendedores que coincidan con la búsqueda (ignorando acentos)
    //
    // Se piden mas de los que se enseñan: con 4 aqui, las publicaciones del
    // quinto que coincidia no salian. Y con orden fijo, para que no cambien de
    // una pagina a otra: primero quien vende, y luego como en /buscar/usuarios.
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
      sellerIds = coinciden.map((s) => s.id);
    }
    } catch (error) {
      sellersFailure = catalogFailure(error);
      Sentry.captureException(error, { tags: { surface: "buscar", query: "sellers" } });
    }
  }

  // MP#08 #5c-3: incluimos created_at + ventas_count en el SELECT para que
  // el sortFn de la rama category pueda aplicar los 4 criterios de orden
  // (price_asc/desc, most_sold, default created_at desc) DENTRO de cada
  // tier (primary sorted + secondary sorted, concat). En la rama
  // no-category Postgres usa estas columnas via .order() como siempre.
  const consultaProductosBase = () =>
    supabase
      .from("products_services")
      .select(selectFields, { count: "exact" })
      .throwOnError();

  type ConsultaProductos = ReturnType<typeof consultaProductosBase>;
  let query: ConsultaProductos;
  type ProductsData = Awaited<ReturnType<ConsultaProductos["range"]>>["data"];
  type ProductRow = NonNullable<ProductsData>[number];
  let products: ProductsData = [];
  let totalCount: number | null = null;
  let searchFailure: CatalogFailure | null = null;
  let categoriaMedida: string | undefined;
  let unidadesEnCamino: ReturnType<typeof leerUnidadesDePrecio> | undefined;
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
      ? supabase.from("categories").select("id, activo").throwOnError().eq("slug", categoriaFiltro).maybeSingle()
      : { data: null },
  ]);
  if (cat?.activo) categoriaMedida = categoriaFiltro;

  if (pagina) {
    totalCount = pagina.total;
    if (pagina.ids.length > 0) {
      unidadesEnCamino = leerUnidadesDePrecio(supabase, pagina.ids);
      const { data } = await consultaProductosBase().in("id", pagina.ids);
      products = (data ?? []).sort((a, b) => pagina.ids.indexOf(a.id) - pagina.ids.indexOf(b.id));
    }
  } else {
  // El camino de antes, para una base que todavia no tiene buscar_publicaciones.
  if (userLocation) {
    query = supabase
      .rpc(
        "search_nearby_products_v4",
        {
          user_lat: userLocation.lat,
          user_lng: userLocation.lng,
          radius_meters: validRadius,
          // Estos dos se omiten en vez de mandarse nulos: su DEFAULT en la
          // funcion ES NULL, asi que omitir y mandar null acaban en el mismo
          // sitio, y el tipo generado solo admite omitir.
          search_term: params.q || undefined,
          seller_ids: universityOnly ? universitySellerIds : sellerIds.length > 0 ? sellerIds : undefined,
          // La rama de /buscar se pide POR SU NOMBRE. Antes se seleccionaba
          // mandando result_limit en nulo, que era demasiado listo: el nulo
          // hacia de interruptor sobre un parametro que se llama "limite", y
          // el tipo generado no sabe declarar un argumento nulable. Ahora la
          // funcion tiene `sin_limite` (migracion 20260826400000) y aqui se
          // omite result_limit, que en esta rama no se usa: el techo lo pone
          // search_hard_cap = 500 dentro de la propia consulta.
          //
          // Por cercania es otra rama, la unica que mide la distancia, y ahi la
          // funcion no pasa de 300.
          ...(orden === "nearest" ? { sort_by_distance: true, result_limit: 300 } : { sin_limite: true }),
          restrict_seller_mode: universityOnly,
        },
        { count: "exact" }
      ).throwOnError()
      // `as unknown as` y no `as any`: los dos constructores son tipos
      // realmente distintos -- .rpc().select() no es .from().select() -- y no
      // existe un tipo generado que los una, asi que aqui hay una afirmacion
      // sin comprobar y no hay forma de evitarla. La diferencia importa: `any`
      // apagaba el chequeo de todo lo que tocara `query` despues, mientras que
      // esto afirma exactamente una conversion y deja lo demas vigilado.
      .select(rpcSelectFields) as unknown as ConsultaProductos;
  } else {
    query = consultaProductosBase()
      .eq("estatus", "disponible");

    if (universityOnly) {
      // Empty/unverified membership must never broaden into the full catalog.
      query = universitySellerIds.length
        ? query.in("creador_id", universitySellerIds)
        : query.eq("id", "00000000-0000-0000-0000-000000000000");
    }

    if (params.q) {
      const patron = quotedFilterValue(searchPattern(params.q));
      let orQuery = `titulo.imatch.${patron},descripcion.imatch.${patron}`;
      if (!universityOnly && sellerIds.length > 0) {
        orQuery += `,creador_id.in.(${sellerIds.join(",")})`;
      }
      query = query.or(orQuery);
    }
  }
  // MP#08 #5c-3: cuando hay filtro de categoria, el orden de los resultados
  // se decide por el ranking primary > secondary del pivote (no por el
  // sort de Postgres). orderedIds se llena en la rama if-category con la
  // concatenacion de primary IDs primero + secondary IDs despues, y mas
  // abajo el SELECT principal lo aplica via .in() + particion + sort JS.
  // primaryIds se expone aqui (no solo dentro del if cat) porque la rama
  // de SELECT/sort de abajo lo necesita para particionar el conjunto de
  // productos en tiers antes de aplicar el sort user-seleccionado.
  let orderedIds: string[] | null = null;
  let primaryIds: string[] = [];

  if (categoriaFiltro) {
    // MP#08 #5c-3 (sobre el read switch 5b 52c477a): dos queries paralelas
    // al pivote, una con is_primary=true y otra con is_primary=false. La
    // concatenacion primary-first define el ranking final. Approach A del
    // Plan Mode #5c D6: 2 round-trips paralelos en lugar de 1 con embed
    // ordering (PostgREST tiene quirks documentados ordenando por columna
    // de join). El validator enum (4036993) garantiza que un slug del form
    // es canonico; el maybeSingle de arriba defiende del caso de URL manipulada.
    if (cat) {
      const [primariesRes, secondariesRes] = await Promise.all([
        supabase
          .from("product_categories")
          .select("product_id").throwOnError()
          .eq("categoria_id", cat.id)
          .eq("is_primary", true),
        supabase
          .from("product_categories")
          .select("product_id").throwOnError()
          .eq("categoria_id", cat.id)
          .eq("is_primary", false),
      ]);

      primaryIds = (primariesRes.data ?? []).map((r) => r.product_id);
      const secondaryIds = (secondariesRes.data ?? []).map((r) => r.product_id);

      // Defensive dedupe: composite PK (product_id, categoria_id) garantiza
      // que un producto solo aparece UNA vez para una categoria dada, y
      // is_primary es una columna no parte del PK, por lo que un product_id
      // esta en a lo sumo UNA de las 2 listas (true XOR false). El Set es
      // belt-and-suspenders contra un schema drift futuro (DROP del PK,
      // RPC que duplique) y sin coste perceptible a 1..3 categorias.
      orderedIds = Array.from(new Set([...primaryIds, ...secondaryIds]));

      if (orderedIds.length > 0) {
        query = query.in("id", orderedIds);
      } else {
        query = query.eq("id", "00000000-0000-0000-0000-000000000000");
      }
    } else {
      orderedIds = [];
      query = query.eq("id", "00000000-0000-0000-0000-000000000000");
    }
  }
  if (params.tipo === "producto" || params.tipo === "servicio") {
    query = query.eq("tipo", params.tipo);
  }
  if (params.price_min) {
    query = query.gte("precio", Number(params.price_min));
  }
  if (params.price_max) {
    query = query.lte("precio", Number(params.price_max));
  }

  // MP#08 #5c-3: el sort de Postgres y el .range() solo aplican cuando NO
  // hay filtro de categoria. Cuando hay categoria, el orden lo decide
  // primero el tier (primary > secondary) y dentro de cada tier se aplica
  // el sort user-seleccionado (price_asc/desc, most_sold, default
  // created_at desc) via sortFn. Tier ordering prevalece sobre sort, salvo
  // por cercania, que manda sola.
  //
  // Tipos: derivamos ProductsData del retorno inferido de supabase-js
  // (.select(...) preserva el shape de columnas seleccionadas) para no
  // romper el binding tipado al ProductCard mas abajo.

  // Lo mas reciente primero y, en la misma fecha, por id. Es el orden de entrada
  // y tambien el desempate de los demas: dos publicaciones con el mismo precio
  // cambiaban de lugar entre paginas, y una salia dos veces y otra ninguna.
  // La fecha admite nulo, y una fila sin fecha no tiene antiguedad que comparar:
  // va al final. Compararla a secas la colaba en cabeza, porque
  // `null < "2026-..."` es true.
  const masReciente = (a: ProductRow, b: ProductRow): number => {
    if (a.created_at === b.created_at) return a.id < b.id ? 1 : -1;
    if (a.created_at === null) return 1;
    if (b.created_at === null) return -1;
    return a.created_at < b.created_at ? 1 : -1;
  };

  // Helper sortFn: comparador segun el sort param. Mismas keys que el
  // .order() de la rama no-category, asi un slug sin category y un slug
  // con category producen ordenes equivalentes DENTRO de cada tier para
  // el mismo sort. Devuelve siempre una funcion (default = created_at desc).
  const sortFn = (sort?: string) => (a: ProductRow, b: ProductRow): number => {
    switch (sort) {
      case "nearest":
        return 0; // Ya vienen por distancia: la ordena la base.
      // Las publicaciones sin precio van SIEMPRE al final, en los dos
      // sentidos. Antes Number(null) las convertia en 0, asi que en "menor a
      // mayor" encabezaban la lista como si fueran las mas baratas — y no son
      // baratas, es que no tienen precio. Una cotizacion no compite en un
      // orden por importe.
      case "price_asc":
      case "price_desc": {
        const pa = a.precio == null ? null : Number(a.precio);
        const pb = b.precio == null ? null : Number(b.precio);
        if (pa === pb) return masReciente(a, b);
        if (pa === null) return 1;
        if (pb === null) return -1;
        return sort === "price_asc" ? pa - pb : pb - pa;
      }
      case "most_sold":
        return Number(b.ventas_count ?? 0) - Number(a.ventas_count ?? 0) || masReciente(a, b);
      default:
        return masReciente(a, b);
    }
  };

  // Por cercania ordena la base en las dos ramas de abajo. La distancia va de
  // 100 en 100 m, asi que hay empates: fecha e id los deshacen siempre igual y
  // ninguna publicacion se repite ni se pierde al cambiar de pagina.
  if (orden === "nearest") {
    query = query
      .order("distance_meters")
      .order("created_at", { ascending: false, nullsFirst: false })
      .order("id", { ascending: false });
  }

  if (orderedIds === null) {
    switch (orden) {
      case "nearest":
        break;
      case "price_asc":
        // nullsFirst explicito en las DOS ramas. En ASC coincide con el
        // default de Postgres, pero se declara igual para que las dos digan lo
        // mismo y no dependa de recordar cual es el default de cada una.
        query = query.order("precio", { ascending: true, nullsFirst: false });
        break;
      case "price_desc":
        // Aqui SI cambia el comportamiento: en DESC el default de Postgres es
        // NULLS FIRST, asi que "mayor a menor" encabezaba con las publicaciones
        // SIN precio. Contradecia el comentario de arriba y lo que ya hacia
        // bien la rama con filtro de categoria.
        query = query.order("precio", { ascending: false, nullsFirst: false });
        break;
      case "most_sold":
        // Mismo caso que precio: ventas_count admite nulo y en DESC el default
        // de Postgres es NULLS FIRST, asi que "mas vendidos" encabezaria con
        // las publicaciones que no tienen el contador puesto.
        query = query.order("ventas_count", { ascending: false, nullsFirst: false });
        break;
    }
    // El mismo desempate que masReciente, y el orden de entrada. created_at
    // tambien admite nulo (DEFAULT now()): lo mas reciente no puede ser lo que
    // no tiene fecha. Por cercania ya se pidio arriba.
    if (orden !== "nearest") {
      query = query
        .order("created_at", { ascending: false, nullsFirst: false })
        .order("id", { ascending: false });
    }

    const res = await query.range(offset, offset + PAGE_SIZE - 1);
    products = res.data;
    totalCount = res.count ?? null;
  } else {
    // Rama category: traemos TODO lo que matchea (q, tipo, price) dentro
    // del .in(orderedIds), particionamos en 2 tiers via Set(primaryIds),
    // ordenamos cada tier con sortFn(orden), concatenamos y
    // paginamos en JS. Trade-off: para categorias muy grandes (>500
    // productos post-filtros) el payload server crece (tamanos actuales en Notion).
    const res = await query;
    const allProducts: ProductRow[] = res.data ?? [];

    const primarySet = new Set(primaryIds);
    const primaryGroup = allProducts.filter((p) => primarySet.has(p.id));
    const secondaryGroup = allProducts.filter((p) => !primarySet.has(p.id));

    const sorter = sortFn(orden);
    primaryGroup.sort(sorter);
    secondaryGroup.sort(sorter);

    // Por cercania manda la distancia, sea la categoria principal o no.
    const fullRanking = orden === "nearest" ? allProducts : [...primaryGroup, ...secondaryGroup];
    totalCount = fullRanking.length;
    products = fullRanking.slice(offset, offset + PAGE_SIZE);
  }
  // La búsqueda por zona no dice quién tiene la identidad aprobada.
  if (userLocation && products) products = conIdentidad(products, await leerCuentas(supabase, products.map(({ id }) => id)));
  }
  } catch (error) {
    // PGRST103: la pagina pedida queda mas alla del total (un enlace viejo, o la
    // lista se acorto). No fallo nada: ahi no hay resultados.
    if ((error as { code?: unknown } | null)?.code !== "PGRST103") {
      searchFailure = universityOnly && universityFailure ? universityFailure : catalogFailure(error);
      Sentry.captureException(error, { tags: { surface: "buscar", query: "products" } });
    }
  }

  const unidades = await (unidadesEnCamino ?? leerUnidadesDePrecio(supabase, (products ?? []).map(({ id }) => id)));

  const totalPages = searchFailure ? 0 : Math.ceil((totalCount ?? 0) / PAGE_SIZE);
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
      p.set("lat", ubicacionDeUrl.lat.toFixed(4));
      p.set("lng", ubicacionDeUrl.lng.toFixed(4));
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
            {totalCount ?? 0}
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

      {escrito && !params.category && !searchFailure && products && products.length > 0 && currentPage === 1 && categoriasSugeridas.length > 0 && (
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
      ) : products && products.length > 0 ? (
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

      {/* Pagination */}
      {conPaginas && (
        <div className="flex items-center justify-center gap-2 pt-4">
          {currentPage > 1 ? (
            <Link
              href={pageUrl(currentPage - 1)}
              className="inline-flex items-center gap-1 rounded-xl bg-[color:var(--card-2)] px-4 py-2 text-sm font-semibold text-[color:var(--fg)] shadow-[inset_0_0_0_1px_var(--border)] transition-all hover:shadow-[inset_0_0_0_1px_var(--brand-tint-strong)]"
            >
              <ChevronLeft className="w-4 h-4" />
              Anterior
            </Link>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-xl px-4 py-2 text-sm font-medium text-[color:var(--fg-dim)] shadow-[inset_0_0_0_1px_var(--border)]">
              <ChevronLeft className="w-4 h-4" />
              Anterior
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
              className="inline-flex items-center gap-1 rounded-xl bg-[color:var(--card-2)] px-4 py-2 text-sm font-semibold text-[color:var(--fg)] shadow-[inset_0_0_0_1px_var(--border)] transition-all hover:shadow-[inset_0_0_0_1px_var(--brand-tint-strong)]"
            >
              Siguiente
              <ChevronRight className="w-4 h-4" />
            </Link>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-xl px-4 py-2 text-sm font-medium text-[color:var(--fg-dim)] shadow-[inset_0_0_0_1px_var(--border)]">
              Siguiente
              <ChevronRight className="w-4 h-4" />
            </span>
          )}
        </div>
      )}
    </div>
  );
}
