import { StorePostOptions } from "@/components/home/store-post-options";
import Link from "@/components/auth/auth-link";
import { MessageCircle, Tag, ArrowRight } from "lucide-react";
import { cn } from "@/lib/utils";
import type { TrustLevel } from "@vicino/shared";
import { FotoPublicacion } from "@/components/product/foto-publicacion";
import { InsigniasDeConfianza } from "@/components/shared/insignias-de-confianza";
import { RatingStars } from "@/components/shared/rating-stars";
import { FavoriteButton } from "@/components/shared/favorite-button";
import { PriceDisplay } from "@/components/shared/price-display";
import { UserAvatar } from "@/components/ui/user-avatar";
import { enlaceAlChat } from "@/lib/chat/entrada-chat";
import { priceFallbackLabel } from "@/lib/price-mode";

export interface StorePostProps {
  id: string;
  /**
   * Ruta del detalle, ya construida. `null` cuando la publicacion no tiene
   * slug: sin slug NO HAY pagina de detalle, porque esa ruta resuelve solo
   * por slug. En ese caso la tarjeta se pinta sin envolver, en vez de
   * ofrecer un boton que lleva a un 404.
   *
   * Se recibe hecha y no se calcula aqui: los datos que hacen falta —la
   * categoria primaria del pivote y el slug— viven en la consulta, no en las
   * props que este componente pinta.
   */
  href: string | null;
  storeId: string;
  store: string;
  letter: string;
  storeAvatar?: string | null;
  tier: TrustLevel;
  /** La cuenta tiene la identidad aprobada. */
  verificada: boolean;
  cat: string;
  when: string;
  flag?: {
    label: string;
    icon?: string;
    tone?: "gold" | "brand";
  };
  title: string;
  price: number | string | null;
  modoPrecio?: string | null;
  unidadPrecio?: string | null;
  rating: number;
  count: number;
  imgUrl?: string;
  imgLabel: string;
  heart?: boolean;
  // A3 sub-fase 3.3: solo true para el PRIMER StorePost del feed siguiendo
  // (LCP candidate). Default false manda lazy load.
  priority?: boolean;
}

/**
 * Envuelve en enlace SOLO si hay a donde ir.
 *
 * Sin esto habria que repetir el mismo ternario en los tres sitios donde la
 * tarjeta enlaza al detalle, y basta con olvidarlo en uno para volver a
 * ofrecer un enlace roto.
 */
function ConEnlace({
  href,
  publicacionId,
  className,
  children,
}: {
  href: string | null;
  publicacionId: string;
  className?: string;
  children: React.ReactNode;
}) {
  if (!href) return <div className={className}>{children}</div>;
  return (
    <Link href={href} className={className} data-interaccion="siguiendo_abrir_ficha" data-interaccion-publicacion={publicacionId}>
      {children}
    </Link>
  );
}

export function StorePost({
  id,
  href,
  storeId,
  store,
  storeAvatar,
  tier,
  verificada,
  cat,
  when,
  flag,
  title,
  price,
  modoPrecio,
  unidadPrecio,
  rating,
  count,
  imgUrl,
  imgLabel,
  heart = false,
  priority = false,
}: StorePostProps) {
  return (
    <article className="flex flex-col mb-4 product-card-custom sm:rounded-2xl overflow-hidden">
      {/* 1. Header de tienda */}
      <header className="flex items-center px-4 py-3 gap-3">
        {/* Perfil y detalle conservan la precarga de Next. Mensaje la desactiva
            mientras la ruta de contacto todavía crea el chat durante el GET. */}
        <Link href={`/vendedor/${storeId}`} data-interaccion="siguiendo_abrir_tienda" className="shrink-0">
          <UserAvatar key={storeAvatar ?? storeId} src={storeAvatar} name={store} size="md" className="rounded-[12px]" />
        </Link>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5">
            <Link
              href={`/vendedor/${storeId}`}
              data-interaccion="siguiendo_abrir_tienda"
              className="font-medium product-card-text truncate hover:underline"
            >
              {store}
            </Link>
            <InsigniasDeConfianza cuenta={{ trust_level: tier, is_verified: verificada }} showLabel={false} />
          </div>
          <div className="text-[13px] product-card-muted flex items-center gap-1.5">
            <span className="truncate">{cat}</span>
            <span>·</span>
            <span suppressHydrationWarning>{when}</span>
          </div>
        </div>
        <StorePostOptions storeId={storeId} href={href} productId={id} />
      </header>

      {/* 2. Flag opcional */}
      {flag && (
        <div className="px-4 mb-2">
          <span
            className={cn(
              "inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold tracking-wide uppercase",
              flag.tone === "gold"
                ? "bg-[rgba(212,168,83,0.18)] text-[color:var(--gold)]"
                : "bg-[var(--brand-tint-strong)] text-brand-texto"
            )}
          >
            {flag.icon === "tag" && <Tag className="w-3 h-3 mr-1" />}
            {flag.label}
          </span>
        </div>
      )}

      {/* 3. Imagen del producto */}
      <ConEnlace
        href={href}
        publicacionId={id}
        className="block relative aspect-square bg-[var(--bg-elev-2)] overflow-hidden"
      >
        <FotoPublicacion
          src={imgUrl}
          alt={title}
          fill
          className="object-cover"
          sizes="(max-width: 768px) 100vw, 512px"
          priority={priority}
          hueco={
            <div className="absolute inset-0 flex items-center justify-center text-[var(--fg-muted)] text-sm font-medium">
              {imgLabel}
            </div>
          }
        />
        <div className="absolute top-3 right-3">
          <FavoriteButton productId={id} initialFavorite={heart} size="md" variant="overlay" />
        </div>
        <div className="absolute bottom-3 left-3 bg-black/60 backdrop-blur-md text-white px-3 py-1.5 rounded-[12px] font-bold text-[15px] tracking-tight shadow-[0_4px_12px_rgba(0,0,0,0.2)]">
          <PriceDisplay amount={price} unidad={unidadPrecio} fallback={priceFallbackLabel(modoPrecio)} className="text-white" />
        </div>
      </ConEnlace>

      {/* 4. Body */}
      <div className="px-4 pt-3 pb-2">
        <ConEnlace href={href} publicacionId={id} className="block">
          <h3 className="font-display text-[15.5px] leading-snug font-medium product-card-text mb-1.5 line-clamp-2">
            {title}
          </h3>
        </ConEnlace>
        {rating > 0 && count > 0 && (
          <RatingStars rating={rating} count={count} size="sm" />
        )}
      </div>

      {/* 5. Footer de acciones. A 320 px los tres botones solo caben juntos, y «Ver», sin su flecha y con menos margen. */}
      <footer className="flex items-center justify-between px-4 pb-4 pt-1">
        <div className="flex items-center min-[360px]:gap-2">
          <FavoriteButton productId={id} initialFavorite={heart} variant="standalone" showLabel />
          <Link
            {...enlaceAlChat({ vendedorId: storeId, productoId: id })}
            className="flex items-center justify-center h-9 px-3 rounded-full text-[13px] font-medium product-card-muted hover:opacity-80 transition-colors"
          >
            <MessageCircle className="w-4 h-4 mr-1.5" />
            Mensaje
          </Link>
        </div>
        {href && (
          <Link
            href={href}
            data-interaccion="siguiendo_abrir_ficha"
            data-interaccion-publicacion={id}
            aria-label={`Ver ${title}`}
            className="flex shrink-0 items-center justify-center whitespace-nowrap h-9 px-3 min-[360px]:px-4 rounded-full product-card-btn text-[13.5px] font-medium hover:opacity-90 transition-colors"
          >
            Ver
            <ArrowRight className="hidden min-[360px]:block w-4 h-4 ml-1.5" />
          </Link>
        )}
      </footer>
    </article>
  );
}
