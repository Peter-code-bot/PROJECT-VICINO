import { publicProfileName } from "@vicino/shared";
import Image from "next/image";
import Link from "@/components/auth/auth-link";
import { RatingStars } from "@/components/shared/rating-stars";
import { SellerBadge } from "@/components/shared/seller-badge";
import { SelloVerificado } from "@/components/shared/sello-verificado";
import { leerConfianza } from "@/lib/perfil/confianza";
import { cn } from "@/lib/utils";
import { inicialDeNombre } from "@/lib/perfil/inicial-de-nombre";
import type { ProductDetailSeller } from "./types";

interface SellerCardMiniProps {
  seller: ProductDetailSeller;
  className?: string;
}

export function SellerCardMini({ seller, className }: SellerCardMiniProps) {
  const initials = inicialDeNombre(publicProfileName(seller, "Vendedor"));
  const { verificada, nivel } = leerConfianza(seller);
  const calificacion = Number(seller.average_rating ?? 0);
  const totalSales = Number(seller.total_sales ?? 0);
  const ventas = `${totalSales} ${totalSales === 1 ? "venta" : "ventas"}`;

  return (
    <Link
      href={`/vendedor/${seller.id}`}
      className={cn(
        "group flex items-center gap-3 rounded-[var(--r-lg)] product-card-custom p-3 transition-colors hover:opacity-90",
        className,
      )}
    >
      <div className="relative h-11 w-11 shrink-0 overflow-hidden rounded-full bg-card-2">
        {seller.foto ? (
          <Image
            src={seller.foto}
            alt={publicProfileName(seller, "Vendedor")}
            fill
            sizes="44px"
            className="object-cover"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center font-display text-base font-semibold text-fg-muted">
            {initials}
          </div>
        )}
      </div>

      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-sm font-semibold text-fg">
            {publicProfileName(seller, "Vendedor Local")}
          </span>
          {verificada ? (
            <SelloVerificado nombre="Vendedor verificado" />
          ) : nivel !== "nuevo" ? (
            <SellerBadge level={nivel} size="sm" />
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-fg-muted">
          {calificacion > 0 ? (
            <>
              <RatingStars rating={calificacion} count={Number(seller.reviews_count ?? 0)} size="sm" />
              <span>{ventas}</span>
            </>
          ) : (
            // Sin estrellas: cinco dibujadas junto a «0 ventas» se leían como una calificación.
            <span>Sin reseñas · {ventas}</span>
          )}
        </div>
      </div>

      <span className="ml-auto inline-flex h-8 shrink-0 items-center rounded-full px-3 text-xs font-semibold product-card-btn transition-colors hover:opacity-90">
        Ver tienda
      </span>
    </Link>
  );
}
