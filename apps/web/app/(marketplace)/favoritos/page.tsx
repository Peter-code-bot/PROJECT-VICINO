import { publicProfileName } from "@vicino/shared";
import { redirect } from "next/navigation";
import * as Sentry from "@sentry/nextjs";
import { createClient } from "@/lib/supabase/server";
import { catalogFailure } from "@/lib/catalogo/estado-consulta";
import { leerUnidadesDePrecio } from "@/lib/precio/leer-unidades";
import { CatalogQueryState } from "@/components/shared/catalog-query-state";
import { clasificarFavorito } from "./clasificar-favorito";
import { queEraLoGuardado } from "./que-era-lo-guardado";
import { ProductCard } from "@/components/product/product-card";
import { FavoritoInactivoCard } from "./favorito-inactivo-card";
import { normalizeCardCategories } from "@vicino/shared";
import type { TrustLevel } from "@vicino/shared";
import { Heart } from "lucide-react";
import Link from "next/link";

export const metadata = { title: "Favoritos" };

export default async function FavoritosPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login?next=/favoritos");

  // S03: LEFT JOIN deliberado sobre products_services (sin !inner) para
  // detectar favoritos cuyo producto fue eliminado, pausado o restringido por RLS,
  // permitiendo mostrarlos con estado apropiado y retirarlos sin errores 404.
  const { data: favorites, error: favoritesError } = await supabase
    .from("favorites")
    .select(
      `
      id,
      producto_id,
      products_services(
        id, titulo, precio, imagen_principal, categoria, slug, precio_negociable, modo_precio, estatus, is_hidden,
        profiles(nombre, trust_level, is_verified, average_rating, reviews_count, es_vendedor, seller_type, nombre_negocio),
        product_categories(is_primary, categories(slug, nombre))
      )
    `
    )
    .eq("usuario_id", user.id)
    .order("created_at", { ascending: false });

  // Un fallo no es «Sin favoritos»: a quien tiene veinte guardados le parecia
  // que los habia perdido. Se dice que no cargaron y se ofrece reintentar.
  if (favoritesError) {
    Sentry.captureException(favoritesError, { tags: { surface: "favoritos" } });
  }
  const favoritesFailure = favoritesError ? catalogFailure(favoritesError) : null;
  const [unidades, queEran] = await Promise.all([
    leerUnidadesDePrecio(supabase, (favorites ?? []).map((fav) => fav.producto_id)),
    queEraLoGuardado(supabase, favorites ?? []),
  ]);

  return (
    <div className="w-full max-w-7xl mx-auto px-4 py-6">
      <h1 className="text-2xl font-heading font-bold mb-6">Mis favoritos</h1>

      {favoritesFailure ? (
        <CatalogQueryState failure={favoritesFailure} section="tus favoritos" />
      ) : favorites && favorites.length > 0 ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
          {favorites.map((fav) => {
            const product = Array.isArray(fav.products_services)
              ? fav.products_services[0]
              : fav.products_services;

            const profile = product?.profiles
              ? Array.isArray(product.profiles)
                ? product.profiles[0]
                : product.profiles
              : null;

            const clasificacion = clasificarFavorito(product);

            if (!clasificacion.disponible) {
              const era = queEran.get(fav.producto_id);
              return (
                <FavoritoInactivoCard
                  key={fav.id}
                  productoId={fav.producto_id}
                  titulo={product?.titulo ?? era?.titulo}
                  imagen={product?.imagen_principal}
                  precio={product?.precio}
                  modoPrecio={product?.modo_precio}
                  vendedorNombre={profile && publicProfileName(profile)}
                  motivo={era?.motivo ?? clasificacion.motivo}
                />
              );
            }

            // 5. Producto disponible: render interactivo normal
            return (
              <ProductCard
                key={fav.id}
                id={product.id}
                titulo={product.titulo}
                // Sin Number(): ver la nota en buscar/page.tsx.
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
                isFavorite={true}
                precioNegociable={product.precio_negociable ?? false}
                modoPrecio={product.modo_precio}
                unidadPrecio={unidades.get(product.id)}
                categories={normalizeCardCategories(
                  (product as { product_categories?: unknown }).product_categories,
                )}
              />
            );
          })}
        </div>
      ) : (
        <div className="text-center py-20">
          <div className="w-16 h-16 mx-auto mb-4 rounded-2xl bg-[color:var(--fg)] flex items-center justify-center">
            <Heart className="w-8 h-8 text-[color:var(--bg)]" />
          </div>
          <h2 className="font-heading font-bold text-lg mb-2">Sin favoritos</h2>
          <p className="text-sm text-[color:var(--fg-muted)] mb-4">
            Guarda productos que te interesen para verlos después
          </p>
          <Link
            href="/buscar"
            className="inline-flex rounded-xl bg-[color:var(--fg)] text-[color:var(--bg)] px-4 py-2 text-sm font-medium transition-opacity hover:opacity-90"
          >
            Explorar productos
          </Link>
        </div>
      )}
    </div>
  );
}
