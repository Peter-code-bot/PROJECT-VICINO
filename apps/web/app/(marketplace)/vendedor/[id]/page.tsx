import { publicProfileName, tieneEnlacesNegocio } from "@vicino/shared";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { ProfileHeader } from "../../perfil/profile-header";
import { ProfileTabs } from "../../perfil/profile-tabs";
import { EnlacesNegocio } from "@/components/profile/enlaces-negocio";
import { CatalogQueryState } from "@/components/shared/catalog-query-state";
import { catalogFailure } from "@/lib/catalogo/estado-consulta";
import { leerResenasDelPerfil } from "@/lib/perfil/resenas";
import { conUnidadDePrecio, leerUnidadesDePrecio } from "@/lib/precio/leer-unidades";
import { OfertaLealtad } from "@/components/lealtad/oferta-lealtad";
import { membresiaPropiaEn, programaActivoDe } from "@/lib/lealtad/datos";
import * as Sentry from "@sentry/nextjs";
import type { Metadata } from "next";

interface Props {
  params: Promise<{ id: string }>;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const supabase = await createClient();
  const { data } = await supabase
    .from("profiles")
    .select("nombre, nombre_negocio, seller_type, es_vendedor")
    .eq("id", id)
    .single();
  const name = publicProfileName(data, "Vendedor");
  return { title: name };
}

/** Avisa del fallo de una lectura y lo devuelve listo para pintar; null si no fallo. */
function falloDe(error: unknown, query: string) {
  if (!error) return null;
  Sentry.captureException(error, { tags: { surface: "vendedor", query } });
  return catalogFailure(error);
}

/**
 * Tarjeta de lealtad del negocio (solo si esta publicada; RLS filtra) y la
 * membresia de quien mira. Un fallo aqui no tumba el perfil: se reporta y la
 * seccion no se pinta.
 */
async function leerLealtad(supabase: Awaited<ReturnType<typeof createClient>>, tienda: string, visitante: string | null) {
  let programa: Awaited<ReturnType<typeof programaActivoDe>> = null;
  let membresia: Awaited<ReturnType<typeof membresiaPropiaEn>> = null;
  try {
    programa = await programaActivoDe(supabase, tienda);
    if (programa && visitante && visitante !== tienda) {
      membresia = await membresiaPropiaEn(supabase, programa.id, visitante);
    }
  } catch (error) {
    Sentry.captureException(error, { tags: { surface: "vendedor", query: "loyalty_programs" } });
  }
  return { programa, membresia };
}

export default async function VendedorPage({ params }: Props) {
  const { id } = await params;
  const supabase = await createClient();

  // Public profile — explicitly exclude PII (email, telefono) and any field
  // not consumed by ProfileHeader/ProfileTabs. RLS allows anonymous read of
  // profiles, so the field list here is the actual privacy boundary.
  const consultaPerfil = supabase
    .from("profiles")
    .select(
      "id, nombre, foto, bio, user_id, username, ubicacion, es_vendedor, seller_type, nombre_negocio, categoria_negocio, metodos_pago_aceptados, trust_level, trust_points, total_sales, average_rating, reviews_count, is_verified, is_hidden, created_at, instagram_usuario, whatsapp_numero, google_maps_url, google_resenas_url, facebook_ruta, facebook_messenger, tiktok_usuario, youtube_ruta, x_usuario, linkedin_ruta, threads_usuario, pinterest_usuario, telegram_usuario"
    )
    .eq("id", id)
    .maybeSingle();

  // allSettled y no all: que falle la sesion no cambia lo que se dice de la
  // tienda (404 o reintentar), que se decide primero.
  const [perfilR, sesionR] = await Promise.allSettled([consultaPerfil, supabase.auth.getUser()]);
  if (perfilR.status === "rejected") throw perfilR.reason;
  const { data: profile, error: falloPerfil } = perfilR.value;

  // 22P02: el enlace no trae un id. Cualquier otro fallo no es «esta tienda no
  // existe»: se lanza y app/error.tsx ofrece reintentar.
  if (falloPerfil && falloPerfil.code !== "22P02") throw new Error("No se pudo leer la tienda", { cause: falloPerfil });
  if (!profile) notFound();
  if (sesionR.status === "rejected") throw sesionR.reason;

  // Usuario autenticado actual (para esconder botón de reportar contenido propio)
  const currentUserId = sesionR.value.data.user?.id ?? null;

  // ProfileHeader expects an `email` field; on public profiles we never
  // surface the real email — pass empty string to satisfy the type.
  const publicProfile = { ...profile, email: "" };

  // Resena de Google: se ofrece SOLO a quien ya le compro a este negocio (una
  // venta completada entre los dos), nunca a cualquiera que pase. Es la regla
  // de Google de no pedir resenas de forma selectiva ni a cambio de algo, y la
  // de VICINO de que la resena de la compra se escribe dentro de VICINO. El
  // dueno la ve igual, para comprobar que su enlace abre.
  const compradorId = publicProfile.google_resenas_url && currentUserId !== id ? currentUserId : null;

  // Nada de esto depende entre si: se pide a la vez.
  const [
    { data: products, error: errorProductos },
    resenas,
    { data: followData },
    { count: followersCount },
    { count: followingCount },
    { count: comprasAlNegocio },
    { programa: programaLealtad, membresia: membresiaLealtad },
  ] = await Promise.all([
    // MP#08 #5c-4: SELECT expandido con product_categories embed para que la
    // data fluya al tipo ProfileTabsProps.products. Render visual de badges en
    // SortableProductCard esta DIFERIDO a 5c-4-bis: ese componente es image-only
    // y requiere diseno de overlay propio (colision con badge PAUSADO + precio
    // hover). Misma decision que perfil/page.tsx.
    supabase
      .from("products_services")
      .select("id, titulo, precio, modo_precio, imagen_principal, categoria, slug, estatus, ventas_count, product_categories(is_primary, categories(slug, nombre))")
      .eq("creador_id", id)
      .eq("estatus", "disponible")
      // Quien vende ve su tienda como la ven los demas: a ellos la base ya les quita las que estan en revision.
      .match(currentUserId === id ? { is_hidden: false } : {})
      // El orden que quien vende acomodo en su cuadricula, igual que en su perfil.
      .order("sort_order", { ascending: true })
      .order("created_at", { ascending: false })
      .then(async ({ data, error }) => ({
        error, data: data && conUnidadDePrecio(data, await leerUnidadesDePrecio(supabase, data.map((p) => p.id))),
      })),
    leerResenasDelPerfil(supabase, id).catch((error: unknown) => ({
      reviewsAsSeller: [], reviewsAsBuyer: [], masResenas: undefined, fallo: falloDe(error, "reviews"),
    })),
    currentUserId && publicProfile.es_vendedor
      ? supabase
          .from("store_follows")
          .select("id")
          .match({ follower_id: currentUserId, store_id: id })
          .maybeSingle()
      : { data: null },
    supabase
      .from("store_follows")
      .select("id", { count: "exact", head: true })
      .eq("store_id", id),
    supabase
      .from("store_follows")
      .select("id", { count: "exact", head: true })
      .eq("follower_id", id),
    compradorId
      ? supabase
          .from("sale_confirmations")
          .select("id", { count: "exact", head: true })
          .eq("buyer_id", compradorId)
          .eq("seller_id", id)
          .eq("status", "completed")
      : { count: null },
    publicProfile.es_vendedor ? leerLealtad(supabase, id, currentUserId) : { programa: null, membresia: null },
  ]);

  const falloProductos = falloDe(errorProductos, "products_services");
  const falloResenas = "fallo" in resenas ? resenas.fallo : null;
  const isFollowing = Boolean(followData);
  const puedeResenarEnGoogle = (comprasAlNegocio ?? 0) > 0;

  return (
    <div data-interaccion-tienda={id} className="max-w-3xl mx-auto px-4 py-6 pb-24 md:pb-8 animate-fade-in-up">
      <ProfileHeader
        profile={publicProfile}
        productCount={products?.length ?? "—"}
        isPublic
        currentUserId={currentUserId}
        isFollowing={isFollowing}
        followersCount={followersCount ?? "—"}
        followingCount={followingCount ?? "—"}
        enlacesNegocio={
          publicProfile.es_vendedor && tieneEnlacesNegocio(publicProfile) ? (
            <EnlacesNegocio
              vendedorId={id}
              enlaces={publicProfile}
              esDueno={currentUserId === id}
              mostrarResenasGoogle={puedeResenarEnGoogle}
            />
          ) : null
        }
      />
      {programaLealtad ? (
        <OfertaLealtad
          programa={programaLealtad}
          sellerId={id}
          sesion={currentUserId !== null}
          esDueno={currentUserId === id}
          membresia={membresiaLealtad}
        />
      ) : null}
      <ProfileTabs
        products={products ?? []}
        reviewsAsSeller={resenas.reviewsAsSeller}
        reviewsAsBuyer={resenas.reviewsAsBuyer}
        masResenas={resenas.masResenas}
        productsPanel={falloProductos ? <CatalogQueryState failure={falloProductos} section="las publicaciones" /> : undefined}
        reviewsPanel={falloResenas ? <CatalogQueryState failure={falloResenas} section="las reseñas" /> : undefined}
        reviewCount={falloResenas ? null : undefined}
        // Aqui dice si quien MIRA puede publicar y ordenar: solo en su propia tienda.
        isVendedor={currentUserId === id && (publicProfile.es_vendedor ?? false)}
        currentUserId={currentUserId}
      />
    </div>
  );
}
