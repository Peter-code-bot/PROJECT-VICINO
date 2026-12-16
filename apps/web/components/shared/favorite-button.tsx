"use client";

import { useFavorite } from "@/hooks/use-favorite";
import { Heart } from "lucide-react";
import { cn } from "@/lib/utils";
import { hapticLight } from "@/lib/haptics";

interface FavoriteButtonProps {
  productId: string;
  initialFavorite: boolean;
  size?: "sm" | "md" | "lg";
  /**
   * "vidrio": dentro de la capsula de vidrio de la ficha (gallery-top-bar):
   * sin fondo propio, 44 px, corazon en la tinta del vidrio y rojo relleno
   * cuando esta guardado, como el nativo de iOS.
   */
  variant?: "overlay" | "standalone" | "vidrio";
  className?: string;
  showLabel?: boolean;
}

export function FavoriteButton({
  productId,
  initialFavorite,
  size = "md",
  variant = "overlay",
  className,
  showLabel = false,
}: FavoriteButtonProps) {
  const { isFavorite, isPending, toggle } = useFavorite(productId, initialFavorite);
  const esVidrio = variant === "vidrio";

  const sizeClasses = {
    sm: "w-8 h-8",
    md: "w-10 h-10",
    lg: "w-12 h-12",
  };

  const iconSize = {
    sm: "w-4 h-4",
    md: "w-5 h-5",
    lg: "w-6 h-6",
  };

  function handleClick(e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    void hapticLight();
    void toggle();
  }

  return (
    <button
      type="button"
      aria-pressed={isFavorite}
      aria-busy={isPending}
      onClick={handleClick}
      disabled={isPending}
      aria-label={isFavorite ? "Quitar de favoritos" : "Agregar a favoritos"}
      data-interaccion-control="guardar"
      data-interaccion-publicacion={productId}
      className={cn(
        "rounded-full flex items-center justify-center transition-all duration-200 active:scale-95 disabled:opacity-50",
        !esVidrio && "hover:scale-110",
        variant === "standalone"
          ? "hover:bg-[color:var(--brand-tint)]"
          : esVidrio
            ? "text-[color:var(--vidrio-tinta)] active:bg-[color:var(--lg-selection)]"
            : isFavorite
              ? "bg-[color:var(--danger)] text-white shadow-[0_4px_12px_rgba(255,59,48,0.35)]"
              : "bg-black/40 backdrop-blur-md hover:bg-black/55 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.15)]",
        showLabel ? "h-10 px-3 gap-1.5 text-[13px] font-medium" : esVidrio ? "h-11 w-11" : sizeClasses[size],
        className
      )}
    >
      <Heart
        className={cn(
          esVidrio ? "h-5 w-5" : iconSize[size],
          variant === "standalone"
            ? isFavorite
              ? "fill-current text-[color:var(--danger)]"
              : "text-[color:var(--fg)]"
            : esVidrio
              ? isFavorite && "fill-current text-[color:var(--danger)]"
              : isFavorite
                ? "fill-current"
                : "text-white"
        )}
        strokeWidth={esVidrio ? 2.2 : undefined}
      />
      {showLabel && <span>{isFavorite ? "Guardado" : "Guardar"}</span>}
    </button>
  );
}
