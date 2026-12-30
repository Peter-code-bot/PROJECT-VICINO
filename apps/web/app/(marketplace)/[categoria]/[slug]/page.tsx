import { cache } from "react";
import { publicProduct } from "@/lib/public-product";
import { createAdminClient } from "@/lib/supabase/admin";
import { leerUbicacionPublica } from "@/lib/geo/ubicacion-publica-servidor";
import { decimalesRejillaAproximada, type DecimalesRejilla, type PrecisionUbicacion } from "@/lib/geo/ubicacion-publica";
import { notFound, redirect } from "next/navigation";
import { esCategoriaDeFicha, rutaDeFicha } from "@/lib/navigation/ruta-de-ficha";
import { loginPara, requiereSesion } from "@/lib/auth/acceso-invitado";
import { ogImageUrl } from "@/lib/og-image";
import { cortarTexto } from "@/lib/cortar-texto";
import { leerUnidadDePrecio } from "@/lib/precio/leer-unidades";
import Link from "next/link";
import type { Metadata } from "next";
import { ChevronRight } from "lucide-react";
import * as Sentry from "@sentry/nextjs";
import { primaryCategoryFull, primaryCategorySlug, textoDeEntrega } from "@vicino/shared";
import { createClient } from "@/lib/supabase/server";
import { ProductView } from "@/components/product/product-view";
import { AvisoRecienPublicada } from "@/components/product/aviso-recien-publicada";
import { AvisoEnRevision } from "@/components/shared/aviso-en-revision";
import { ProductDetailMobile } from "@/components/product/product-detail-mobile";
import { ProductDetailDesktop } from "@/components/product/product-detail-desktop";
import { leerDiasDeAtencion } from "@/lib/citas/leer-dias-de-atencion";
import { readSellerReviews } from "@/lib/reviews/read";
import { partesEnPuebla } from "@/lib/comunidades/eventos/hora-puebla";
import { cuentaEnRevision } from "@/lib/perfil/cuenta-en-revision";
import type {
  ProductDetailCoupon,
  ProductDetailData,
  ProductDetailExtras,
} from "@/components/product/types";

interface Props {
  params: Promise<{ categoria: string; slug: string }>;
}

// MP#08 #4 Fase 1B (D-B Opcion beta): canonical link derivado de la primary
// del pivote para que las URLs viejas con [categoria] != primary actual sean
// dedupeadas por Google (mismo patron de SITE_URL que report-webhook).
const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL ?? "https://vicinomarket.com";

/** Lo unico de la ubicacion que cruza al cliente: sin coordenadas. */
interface FichaUbicacion { available: boolean; precision: PrecisionUbicacion; revision: number | null; decimales: DecimalesRejilla }

// Una sola consulta a Auth por peticion: la comparten generateMetadata y la
// pagina, que corren en la misma peticion (React cache).
const sesionDeLaFicha = cache(async () => (await createClient()).auth.getUser());

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { categoria, slug } = await params;
  // Fuera de una categoria no hay ficha, tampoco en el <head>: ni titulo, ni
  // descripcion, ni imagen. Ver lib/navigation/ruta-de-ficha.ts.
  if (!esCategoriaDeFicha(categoria)) return { title: "Producto no encontrado" };
  // Y sin sesion, lo mismo que la pagina: nada de la ficha. Queda el titulo
  // por defecto del sitio.
  const { data: { user } } = await sesionDeLaFicha();
  if (!user && requiereSesion(rutaDeFicha(categoria, slug))) return {};
  const supabase = await createClient();

  // MP#08 #4 Fase 1B: SELECT expandido con product_categories embed (solo
  // slug) para construir canonical + og:url. titulo + descripcion + imagen
  // siguen iguales que pre-1B. Si el pivote esta vacio, fallback a
  // categoria TEXT vivo (Option a D1B-C) -- el detail page principal ya
  // loggea Sentry sobre ese edge si dispara.
  const { data: product } = await supabase
    .from("products_services")
    .select("titulo, descripcion, imagen_principal, galeria_imagenes, precio, slug, categoria, product_categories(is_primary, categories(slug))")
    .eq("slug", slug)
    .single();

  if (!product) return { title: "Publicación no disponible" };

  const primarySlugMeta = primaryCategorySlug(
    (product as { product_categories?: unknown }).product_categories,
  );
  const canonicalPath = `/${primarySlugMeta ?? product.categoria}/${product.slug}`;
  const canonical = `${SITE_URL}${canonicalPath}`;
  const descripcion = product.descripcion == null ? undefined : cortarTexto(product.descripcion, 160);

  return {
    title: product.titulo,
    description: descripcion,
    alternates: { canonical },
    openGraph: {
      title: `${product.titulo} — VICINO`,
      description: descripcion,
      // Antes: posterUrl(imagen_principal) y lista vacia si no habia. Eso
      // dejaba sin previsualizacion a los productos cuyo _thumb.jpg no llego
      // a generarse (la generacion es best-effort y solo deja un console.warn)
      // y a los que no tienen imagen principal. ogImageUrl prefiere una imagen
      // real de la galeria y cae al logotipo del sitio: nunca queda vacio.
      images: [ogImageUrl(product.imagen_principal, product.galeria_imagenes, SITE_URL)],
      url: canonical,
    },
  };
}

export default async function ProductDetailPage({ params }: Props) {
  const { categoria, slug } = await params;
  // Antes de tocar la base. El layout de [categoria] ya responde 404 a esto,
  // pero Next lo renderiza en paralelo con la pagina: sin esta guarda, la ficha
  // viajaria igual en el payload RSC de esa misma respuesta.
  if (!esCategoriaDeFicha(categoria)) notFound();
  const supabase = await createClient();

  const { data: { user }, error: authError } = await sesionDeLaFicha();
  if (authError && authError.name !== "AuthSessionMissingError") {
    throw new Error("No se pudo verificar la sesión. Intenta de nuevo.");
  }
  // La ficha exige sesion (requiereSesion) y la pagina lo hace cumplir por su
  // cuenta, sin depender de que el proxy haya visto la peticion. Va antes de
  // leer la publicacion.
  const ruta = rutaDeFicha(categoria, slug);
  if (!user && requiereSesion(ruta)) redirect(loginPara(ruta));

  // MP#08 #4 Fase 1A: incluimos product_categories embed para que el
  // breadcrumb derive el nombre legible de la PRIMARY del pivote (no del
  // pretty-print de categoria TEXT). categoria TEXT sigue en el SELECT (`*`)
  // y el render lo usa como fallback si por algun edge case el pivote
  // estuviera vacio (logueado a Sentry abajo).
  // Las 33 columnas que esta página usa, una a una, en vez de `*`.
  //
  // No es manía: products_services tiene 36 columnas y una de ellas es
  // `ubicacion_geo`, la coordenada EXACTA de la publicación. El feed público
  // solo expone la distancia redondeada a 100 m, y `get_product_location`
  // está revocada a anon precisamente para no revelar la posición de un
  // vendedor — pero mientras esta consulta pidiera `*`, la columna cruda
  // viajaba al cliente en cada ficha, y el rol anon necesitaba privilegio de
  // lectura sobre ella para que la página no reventara.
  //
  // Con la lista explícita, quitar ese privilegio es seguro. El orden y los
  // nombres salen de information_schema; si se añade una columna nueva y hace
  // falta aquí, hay que añadirla también a esta lista (que es justo la
  // revisión que `*` se saltaba).
  //
  // Faltan tres a propósito: `ubicacion_geo`, por lo de arriba;
  // `search_vector`, un tsvector que sólo sirve para el índice de búsqueda y
  // que `*` venía arrastrando hasta el navegador sin que nadie lo leyera, y
  // `delivery_radius_km`, que guarda un alcance que nadie eligió.
  //
  // ORDEN DE DESPLIEGUE: este cambio va a producción ANTES de revocar el
  // privilegio. Al revés rompe la ficha para todo el mundo mientras dure el
  // despliegue.
  const { data: product, error: productError } = await supabase
    .from("products_services")
    .select(
      `
      id, creador_id, titulo, titulo_en, descripcion, descripcion_en, slug,
      precio, tipo, categoria, categoria_id, imagen_principal,
      galeria_imagenes, ubicacion, tipo_entrega, estatus, ventas_count,
      vistas_count, favoritos_count, created_at, updated_at,
      gallery_layout, gallery_sizes, allow_appointments,
      appointment_start_time, appointment_end_time,
      appointment_duration_minutes, precio_negociable, is_hidden, estado,
      color, modo_precio, sort_order,
      profiles!inner(
        id, nombre, foto, trust_level, metodos_pago_aceptados,
        average_rating, reviews_count, total_sales, es_vendedor, seller_type, nombre_negocio, is_verified),
      product_categories(is_primary, categories(slug, nombre))
    `
    )
    .eq("slug", slug)
    // .neq() (NOT .eq("disponible")) on purpose — RLS already filters
    // non-creators to disponible-only via block_aware_products_select; the
    // creator-bypass path needs to keep working so a seller can preview their
    // own pausado/borrador/agotado listing detail before relisting it.
    .neq("estatus", "eliminado")
    .single();

  if (productError && productError.code !== "PGRST116") {
    throw new Error("No se pudo cargar el producto. Intenta de nuevo.");
  }
  if (!product) notFound();

  const seller = Array.isArray(product.profiles)
    ? product.profiles[0]
    : product.profiles;

  const isOwner = user?.id === product.creador_id;
  // Solo a quien publicó se le pregunta por su cuenta, y solo a esa persona se le dice.
  const cuentaPromise = isOwner ? cuentaEnRevision(supabase, product.creador_id) : Promise.resolve(false);

  const reviewsQuery = readSellerReviews(supabase, product.creador_id);

  const couponsQuery = supabase
    .from("coupons")
    .select("codigo, tipo_descuento, valor")
    .eq("vendedor_id", product.creador_id)
    .eq("activo", true)
    // El vencimiento es un dia, guardado como su medianoche UTC: el cupon sirve
    // hasta que ese dia termina en Puebla.
    .or(`fecha_expiracion.is.null,fecha_expiracion.gte.${partesEnPuebla(new Date().toISOString()).fecha}T00:00:00Z`)
    .limit(5);

  // Arranca ya, en paralelo con reseñas, cupones y favoritos; se espera al
  // final, cuando se arma `data`. La ficha ya paso la RLS (el SELECT de arriba);
  // el dato autorizado lo calcula la base igual que para el mapa, y al cliente
  // solo cruzan la disponibilidad, el modo, los decimales y, para un punto
  // exacto publicado, su revision.
  const locationPromise = (async (): Promise<FichaUbicacion> => {
    try {
      const admin = createAdminClient();
      const lectura = await leerUbicacionPublica(admin, product.id, decimalesRejillaAproximada(process.env.VICINO_MAPA_RPC));
      if (lectura.estado === "error") throw lectura.error;
      const { disponible, precision, revision, decimales } = lectura.ubicacion;
      return { available: disponible, precision, revision: precision === "exacta" ? revision : null, decimales };
    } catch (error) {
      Sentry.captureException(error, { tags: { action: "productDetailPage", step: "location_map_available" } });
      return { available: false, precision: "aproximada", revision: null, decimales: 2 };
    }
  })();

  // Los días de quien da citas, también en paralelo y aparte: si no se pueden leer, la ficha sale sin ellos.
  const diasPromise = product.allow_appointments ? leerDiasDeAtencion(supabase, product.id) : undefined;
  // También en paralelo. Nunca falla: si no se pudo leer, el precio sale solo.
  const unidadPromise = leerUnidadDePrecio(supabase, product.id);

  // Start both queries now; only their local Suspense boundaries wait for them.
  const extras: Promise<ProductDetailExtras> = Promise.allSettled([reviewsQuery, couponsQuery])
    .then(([reviewResult, couponResult]) => ({
      reviews: reviewResult.status === "fulfilled" ? reviewResult.value.reviews : [],
      ...(reviewResult.status === "fulfilled" ? {
        reviewSummary: reviewResult.value.summary, ownLocalReview: reviewResult.value.own_local_review,
      } : { reviewsError: "No se pudieron cargar las reseñas." }),
      coupons: couponResult.status === "fulfilled" ? (couponResult.value.data ?? []) as ProductDetailCoupon[] : [],
      ...(couponResult.status === "rejected" || couponResult.value.error ? { couponsError: "No se pudieron cargar los cupones." } : {}),
    }));

  let isFavorite = false;
  if (user) {
    const { data: fav, error: favoriteError } = await supabase
      .from("favorites")
      .select("id")
      .eq("usuario_id", user.id)
      .eq("producto_id", product.id)
      .maybeSingle();
    if (favoriteError) throw new Error("No se pudieron cargar tus favoritos. Intenta de nuevo.");
    isFavorite = !!fav;
  }

  // La entrega se dice con las palabras de la opcion que eligio quien vende,
  // aunque ya no se ofrezca. Una desconocida no se traduce a otra: la celda no sale.
  const deliveryLabel = textoDeEntrega(product.tipo_entrega) ?? "";

  // MP#08 #4 Fase 1A: derive primary del pivote para breadcrumb + MetaRow.
  // Si el pivote esta vacio (edge improbable post-29ccefe pero defensivo
  // para drift futuro), categoryName queda null y MetaRow + breadcrumb caen
  // al fallback de categoria TEXT. Loggeamos a Sentry para observar drift.
  const primaryCat = primaryCategoryFull(
    (product as { product_categories?: unknown }).product_categories,
  );
  if (!primaryCat) {
    Sentry.captureMessage(
      `product detail pivot fallback: product ${product.id} (slug ${product.slug}) sin primary en product_categories, render usa categoria TEXT legacy`,
      {
        level: "warning",
        tags: { action: "productDetailPage", step: "pivot_primary_fallback" },
        contexts: {
          product: { id: product.id, slug: product.slug, categoria: product.categoria },
        },
      },
    );
  }
  const categoryName = primaryCat?.nombre ?? null;

  // Solo un booleano de presencia cruza al RSC; la ruta de la imagen vuelve a
  // comprobar RLS. Se resuelve aqui, tras las lecturas de reseñas, cupones y
  // favoritos que ya estaban en vuelo, para no anadir un viaje en serie al
  // TTFB de cada ficha. Y si falla, el texto de ubicacion sigue siendo util;
  // el fallo queda en Sentry, porque un catch mudo aqui escondia una clave
  // ausente o rotada para siempre.
  const [location, todaLaCuenta] = await Promise.all([locationPromise, cuentaPromise]);
  const enRevision = isOwner && (todaLaCuenta || product.is_hidden);

  const data: ProductDetailData = {
    // Una sola clave por render de la ficha, compartida por el detalle movil y
    // el de escritorio: los dos se pintan a la vez y solo los separa el CSS
    // (`md:hidden` / `hidden md:block`). Generarla en cada componente daria dos
    // claves distintas para una misma ficha y el aviso "quiere comprar" se
    // duplicaria segun el ancho de pantalla desde el que se pulsara. Esta
    // pagina es dinamica (lee la sesion con getUser), asi que cada visita trae
    // una clave nueva, que es lo que el contrato define como intencion nueva.
    purchaseIntentKey: crypto.randomUUID(),
    product: {
      ...publicProduct(product),
      unidad_precio: await unidadPromise,
      location_map_available: location.available,
      location_precision: location.precision,
      location_revision: location.revision,
      location_decimales: location.decimales,
      appointment_days: await diasPromise,
    },
    seller: seller as unknown as ProductDetailData["seller"],
    reviews: [],
    coupons: [],
    extras,
    isFavorite,
    user: user ? { id: user.id } : null,
    isOwner,
    sePuedeCompartir: !enRevision,
    deliveryLabel,
    categoryName,
  };

  return (
    <div data-navigation-kind="product" data-navigation-ready={crypto.randomUUID()} className="max-w-4xl mx-auto break-words md:py-8">
      <ProductView productId={product.id} />
      {isOwner && (
        <AvisoRecienPublicada titulo={product.titulo} seVe={product.estatus === "disponible" && !enRevision} enRevision={enRevision} />
      )}
      {enRevision && <AvisoEnRevision dondeSeComparte de={todaLaCuenta ? "cuenta" : undefined} className="m-4 md:mt-0" />}
      <div className="hidden md:flex items-center gap-2 text-sm text-muted-foreground mb-6 px-4">
        <Link href="/" className="hover:text-brand-texto transition-colors">
          Inicio
        </Link>
        <ChevronRight className="w-4 h-4" />
        <Link
          // MP#08 #4 Fase 1B: href deriva del mismo source que el label
          // (primaryCat.slug, derivado arriba) -- cierra el estado mixto
          // label-del-pivote/href-del-TEXT de 1A. Fallback TEXT activo
          // mientras 1C no corra. label + href = misma fuente.
          href={`/buscar?category=${primaryCat?.slug ?? product.categoria}`}
          className="hover:text-brand-texto transition-colors first-letter:uppercase"
        >
          {categoryName ?? product.categoria.replaceAll("-", " ")}
        </Link>
        <ChevronRight className="w-4 h-4" />
        <span className="text-foreground truncate max-w-xs">
          {product.titulo}
        </span>
      </div>

      <div className="md:hidden">
        <ProductDetailMobile {...data} />
      </div>
      <div className="hidden md:block">
        <ProductDetailDesktop {...data} />
      </div>
    </div>
  );
}
