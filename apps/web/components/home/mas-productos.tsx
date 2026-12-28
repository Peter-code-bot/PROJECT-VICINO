"use client";

import { publicProfileName } from "@vicino/shared";

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { ProductCard } from "@/components/product/product-card";
import { BotonActualizar } from "@/components/shared/boton-actualizar";
import { useInfiniteCursor } from "@/hooks/use-infinite-cursor";
import { pideActualizar } from "@/lib/avisar-error";
import { catalogFailure } from "@/lib/catalogo/estado-consulta";
import { enSegundoPlano } from "@/lib/net/segundo-plano";
import { normalizeCardCategories, type TrustLevel } from "@vicino/shared";

const getMoreFeedProducts = enSegundoPlano("getMoreFeedProducts");

/**
 * A5.2: flat "Mas productos" infinite-scroll section. Mounted at the
 * BOTTOM of the home Para ti feed (after the 15 category carousels).
 *
 * Option C of the design: the carousels above stay frozen on the
 * initial 150 products (grouping is server-side, deterministic, never
 * re-shuffles under the user's finger). This component owns
 * everything BEYOND those 150, newest first and without more than two
 * in a row from the same account (the Server Action spreads each page),
 * in a flat responsive grid.
 *
 * Cursor boundary: page.tsx passes initialCursor = the OLDEST
 * created_at of the initial 150. The Server Action filters
 * created_at < cursor, so by construction this component CANNOT show
 * a product that any carousel above is also rendering.
 *
 * Less-than-150 catalog: page.tsx passes initialCursor === null when
 * the initial fetch returned fewer than 150 items. The component then
 * renders nothing -- no sentinel, no IntersectionObserver, no fetch
 * (mirrors the chat <50 messages case in A5.1).
 *
 * Realtime / revalidatePath: this surface does NOT subscribe to
 * Realtime. Freshness is delegated to revalidatePath('/') which
 * re-runs the home Server Component on next navigation, recomputing
 * the initial 150 AND the initialCursor handed to this component.
 * The Server Component re-render unmounts and re-mounts this
 * component with the fresh boundary, so a newly-published product
 * naturally appears either in the carousels (if it lands in the new
 * 150) or in the first page below (if the catalog had pushed it out).
 */

interface MasProductosProduct {
  id: string;
  titulo: string;
  precio: number | string | null;
  imagen_principal: string | null;
  categoria: string;
  slug: string | null;
  created_at: string;
  precio_negociable: boolean | null;
  modo_precio: string | null;
  unidad_precio?: string | null;
  profiles: unknown;
  product_categories: unknown;
}

interface MasProductosProps {
  initialCursor: string | null;
  lat?: number;
  lng?: number;
}

const productKey = (product: MasProductosProduct) => product.id;

export function MasProductos({ initialCursor, lat, lng }: MasProductosProps) {
  const sentinelRef = useRef<HTMLDivElement>(null);
  const pausedRef = useRef(false);
  const retryingRef = useRef(false);
  const [paused, setPaused] = useState(false);
  const [rateLimited, setRateLimited] = useState(false);
  const [retryUntil, setRetryUntil] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const { items, isLoading, hasMore, error, loadMore } = useInfiniteCursor<
    MasProductosProduct,
    string
  >({
    action: async ({ cursor, limit }) => {
      // The hook gates loadMore on cursor !== null (hasMore guard).
      const result = await getMoreFeedProducts(cursor as string, limit, lat, lng);
      const failure = result.error ? catalogFailure(result) : null;
      return {
        items: result.items as MasProductosProduct[],
        nextCursor: result.nextCursor,
        error: result.error,
        code: failure?.kind === "rate_limited" ? "rate_limited" : undefined,
        retryAfter: failure?.retryAfter,
      };
    },
    initialItems: [],
    initialCursor,
    limit: 30,
    prepend: false,
    getKey: productKey,
  });

  const requestNext = useCallback(async () => {
    pausedRef.current = true;
    const result = await loadMore();
    if (result.status === "failed") {
      pausedRef.current = true;
      setPaused(true);
      setRateLimited(result.code === "rate_limited");
      if (typeof result.retryAfter === "number" && result.retryAfter > 0) {
        setRetryUntil(Date.now() + result.retryAfter * 1000);
      } else {
        setRetryUntil(null);
      }
    } else if (result.status === "loaded") {
      pausedRef.current = false;
      setPaused(false);
      setRateLimited(false);
      setRetryUntil(null);
    }
  }, [loadMore]);

  useEffect(() => {
    if (retryUntil === null || retryUntil <= now) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [retryUntil, now]);

  const retry = useCallback(async () => {
    if (retryingRef.current || isLoading || (retryUntil !== null && retryUntil > Date.now())) return;
    retryingRef.current = true;
    try {
      await requestNext();
    } finally {
      retryingRef.current = false;
    }
  }, [isLoading, requestNext, retryUntil]);

  useEffect(() => {
    if (!hasMore || paused) return;
    const sentinel = sentinelRef.current;
    if (!sentinel) return;
    // No container ref needed: the home scrolls on the window itself
    // (the page layout does not wrap content in an overflow-y-auto
    // container), so root: null defaults to the viewport.
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry?.isIntersecting) return;
        if (isLoading || pausedRef.current) return;
        void requestNext();
      },
      { rootMargin: "200px 0px", threshold: 0 },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasMore, isLoading, paused, requestNext]);

  // Catalog smaller than the initial 150 -> nothing to load. Render
  // nothing (no header, no sentinel) to match the visual contract:
  // "Mas productos" only appears when there ARE more products.
  if (initialCursor === null) return null;

  return (
    <section className="px-4 pb-8">
      <div className="max-w-7xl mx-auto">
        <div className="mb-3">
          <div className="text-[10.5px] font-bold uppercase tracking-[0.12em] text-brand-texto">
            Sigue explorando
          </div>
          <h2 className="font-heading text-xl font-bold text-[color:var(--fg)]">
            Más productos
          </h2>
        </div>

        {items.length > 0 && (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
            {items.map((p) => {
              const profile = Array.isArray(p.profiles) ? p.profiles[0] : p.profiles;
              const profileShape = profile as
                | {
                    nombre?: string;
                    trust_level?: string;
                    is_verified?: boolean | null;
                    average_rating?: number;
                    reviews_count?: number;
                  }
                | null
                | undefined;
              return (
                <ProductCard
                  metricSurface="inicio"
                  key={p.id}
                  id={p.id}
                  titulo={p.titulo}
                  precio={p.precio}
                  imagen={p.imagen_principal}
                  categoria={p.categoria}
                  slug={p.slug ?? p.id}
                  vendedor={{
                    nombre: publicProfileName(profileShape, "Vendedor"),
                    trust_level: (profileShape?.trust_level as TrustLevel) ?? "nuevo",
                    is_verified: profileShape?.is_verified,
                  }}
                  rating={Number(profileShape?.average_rating ?? 0)}
                  reviewsCount={Number(profileShape?.reviews_count ?? 0)}
                  precioNegociable={p.precio_negociable ?? false}
                  modoPrecio={p.modo_precio}
                  unidadPrecio={p.unidad_precio}
                  categories={normalizeCardCategories(p.product_categories)}
                />
              );
            })}
          </div>
        )}

        {/* Sentinel: 1px, observed only while hasMore. The rootMargin
            of 200px primes the next fetch BEFORE the user reaches the
            visual end of the grid -- the load feels seamless rather
            than gated on hitting an empty space. */}
        {hasMore && !paused && <div ref={sentinelRef} className="h-px" aria-hidden="true" />}

        {isLoading && (
          <div className="flex justify-center py-6 text-[color:var(--fg-muted)]">
            <Loader2 className="h-5 w-5 animate-spin" />
          </div>
        )}

        {error && <div role="alert" className="px-2 py-3 text-center text-xs text-[color:var(--danger)]">
          <p>{rateLimited ? "Demasiadas solicitudes. Espera antes de cargar más productos." : error}</p>
          <BotonActualizar mensaje={error} />
          {hasMore && !pideActualizar(error) && <button type="button" onClick={() => void retry()} disabled={isLoading || (retryUntil !== null && retryUntil > now)}>
            {retryUntil !== null && retryUntil > now
              ? `Reintentar en ${Math.ceil((retryUntil - now) / 1000)} s`
              : "Reintentar"}
          </button>}
        </div>}

        {!hasMore && items.length > 0 && (
          <div className="py-8 text-center text-[13px] text-[color:var(--fg-muted)]">
            No hay más productos por ahora
          </div>
        )}
      </div>
    </section>
  );
}
