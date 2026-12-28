"use client";

import { ArrowRight, Heart, Search, Store } from "lucide-react";
import { CATEGORIES, TrustLevel, primaryCategoryFull, primaryCategorySlug, publicProfileName } from "@vicino/shared";
import Link from "@/components/auth/auth-link";
import { FollowingRail } from "@/components/home/following-rail";
import { StorePost } from "@/components/home/store-post";
import { FollowButton } from "@/components/shared/follow-button";
import { UserAvatar } from "@/components/ui/user-avatar";
// Solo el tipo: el modulo es server-only y este componente es de cliente.
import type { HomeSessionValue } from "@/lib/home-session-data";
import { inicialDeNombre } from "@/lib/perfil/inicial-de-nombre";

interface SiguiendoFeedProps {
  data: Pick<HomeSessionValue, "user" | "noFollows" | "nearbyStores" | "followingPosts" | "followingTruncated" | "followedStoresData">;
}

/** La pestaña «Siguiendo» de Inicio. */
export function SiguiendoFeed({ data }: SiguiendoFeedProps) {
  const { user, noFollows, nearbyStores, followingPosts, followingTruncated, followedStoresData } = data;
  return (
    <div className="max-w-lg mx-auto pb-12">
      {!user ? (
        <div className="px-4 py-20 text-center">
          <div className="mx-auto max-w-sm">
            <div className="relative mx-auto mb-6 h-20 w-20">
              <div className="absolute inset-0 rotate-6 rounded-[20px] bg-[color:var(--brand-tint)]" />
              <div className="absolute inset-0 -rotate-3 rounded-[20px] bg-[color:var(--brand-tint)]" />
              <div className="relative flex h-20 w-20 items-center justify-center rounded-[20px] bg-[color:var(--brand-tint-strong)] shadow-[inset_0_0_0_1px_var(--brand-tint-strong)] text-brand-texto">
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
              className="inline-block mt-6 text-sm font-medium text-brand-texto hover:underline transition-colors"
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
              <div className="relative flex h-16 w-16 items-center justify-center rounded-[18px] bg-[color:var(--brand-tint-strong)] shadow-[inset_0_0_0_1px_var(--brand-tint-strong)] text-brand-texto">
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
                    <UserAvatar src={store.foto} name={publicProfileName(store)} size="md" className="w-12 h-12 rounded-xl" />
                    <div className="flex-1 min-w-0">
                      <Link href={`/vendedor/${store.id}`} data-interaccion="siguiendo_abrir_tienda" className="font-medium text-[color:var(--fg)] truncate block">
                        {publicProfileName(store)}
                      </Link>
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
                  letter={inicialDeNombre(publicProfileName(post.profiles))}
                  tier={(post.profiles.trust_level as TrustLevel) ?? "nuevo"}
                  verificada={post.profiles.is_verified === true}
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
                  unidadPrecio={post.unidad_precio}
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
              {followingTruncated
                ? `Las ${followingPosts.length} más recientes · entra a una tienda para ver más`
                : "Estás al día · nada nuevo por ahora"}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
