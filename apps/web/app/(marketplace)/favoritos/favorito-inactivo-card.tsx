"use client";

import { useState } from "react";
import { Heart, PackageX } from "lucide-react";
import { toast } from "sonner";
import { avisarError } from "@/lib/avisar-error";
import { cn } from "@/lib/utils";
import { posterUrl } from "@/lib/video-thumbnail";
import { useFavorites } from "@/components/layout/favorites-provider";
import { FotoPublicacion } from "@/components/product/foto-publicacion";
import type { MotivoInactivo } from "./clasificar-favorito";

/** La insignia y, debajo del título, qué pasó. */
const QUE_PASO: Record<MotivoInactivo, { insignia: string; texto: string }> = {
  pausado: { insignia: "Pausado", texto: "En pausa, puede volver" },
  agotado: { insignia: "Agotado", texto: "Se agotó" },
  eliminado: { insignia: "No disponible", texto: "Ya no está publicado" },
  // Sin decir por qué: puede ser un bloqueo, o que la base no contestó.
  no_disponible: { insignia: "No disponible", texto: "Ahora no se puede ver" },
};

export interface FavoritoInactivoCardProps {
  productoId: string;
  titulo?: string | null;
  imagen?: string | null;
  precio?: number | string | null;
  modoPrecio?: string | null;
  vendedorNombre?: string | null;
  motivo: MotivoInactivo;
  onRemove?: (
    productoId: string
  ) => Promise<{ error?: string } | { success: boolean; isFavorite: boolean }>;
}

export function FavoritoInactivoCard({
  productoId,
  titulo,
  imagen,
  vendedorNombre,
  motivo,
  onRemove,
}: FavoritoInactivoCardProps) {
  const favorites = useFavorites();
  const [isRemoved, setIsRemoved] = useState(false);
  const [isPending, setIsPending] = useState(false);

  if (isRemoved) {
    return null;
  }

  async function handleRemove(e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (isPending) return;

    setIsPending(true);
    // Optimistic removal from provider
    favorites.setFavorite(productoId, false);

    try {
      const action = onRemove ?? (await import("./actions")).removeFavorite;
      const res = await action(productoId);
      if (res && "error" in res && res.error) {
        avisarError(res.error);
        favorites.setFavorite(productoId, true);
      } else {
        setIsRemoved(true);
        toast.success("Favorito retirado");
      }
    } catch {
      avisarError("No se pudo quitar de favoritos. Intenta de nuevo.");
      favorites.setFavorite(productoId, true);
    } finally {
      setIsPending(false);
    }
  }

  const { insignia, texto } = QUE_PASO[motivo];

  return (
    <div
      className={cn(
        "group relative block w-full min-w-0 overflow-hidden rounded-2xl product-card-custom transition-all duration-300 opacity-80",
        "border border-border/60 bg-card/60 select-none"
      )}
      role="region"
      aria-label={`${titulo ?? "Publicación"} (${insignia})`}
    >
      {/* Image container */}
      <div className="relative aspect-square overflow-hidden bg-bg-elev-2">
        <FotoPublicacion
          src={imagen && posterUrl(imagen)}
          alt={titulo ?? "Publicación no disponible"}
          fill
          className="object-cover grayscale-[40%] opacity-70"
          sizes="(max-width: 640px) 50vw, (max-width: 1024px) 33vw, 25vw"
          hueco={
            <div className="flex h-full flex-col items-center justify-center gap-1.5 text-muted-foreground p-4 text-center">
              <PackageX className="h-8 w-8 stroke-[1.5]" aria-hidden="true" />
              <span className="text-[11px] font-medium leading-tight">No disponible</span>
            </div>
          }
        />

        {/* Status chip top-left */}
        <div className="absolute top-2 left-2 z-10">
          <span
            className={cn(
              "inline-flex items-center rounded-md px-2 py-1 text-[10px] font-heading font-bold uppercase tracking-wider shadow-sm",
              motivo === "pausado" || motivo === "agotado"
                ? "bg-[#1E222E]/90 text-white"
                : "bg-danger/90 text-white"
            )}
          >
            {insignia}
          </span>
        </div>

        {/* Favorite removal button bottom-right. Sin backdrop-blur: el rojo
            es opaco, asi que solo gastaba una capa de vidrio sin verse. Se ve
            de 32 px y se toca en 44. */}
        <button
          type="button"
          disabled={isPending}
          aria-label="Quitar de favoritos"
          title="Quitar de favoritos"
          onClick={handleRemove}
          className={cn(
            "absolute bottom-2 right-2 inline-flex h-8 w-8 items-center justify-center rounded-full transition-all duration-200 z-10",
            "after:absolute after:-inset-1.5 after:content-['']",
            "hover:scale-110 active:scale-95 bg-danger text-white shadow-[0_4px_12px_rgba(255,59,48,0.35)]"
          )}
        >
          <Heart className="h-4 w-4 fill-current" strokeWidth={2} />
        </button>
      </div>

      {/* Content */}
      <div className="relative pt-4 px-3.5 pb-3">
        {/* Title */}
        <div className="h-[2.6em] overflow-hidden">
          <h3 className="line-clamp-2 font-heading font-bold text-[14.5px] leading-[1.3] tracking-[-0.3px] text-fg-muted">
            {titulo ?? "Publicación no disponible"}
          </h3>
        </div>

        {/* Seller / Subtitle */}
        <div className="mt-2 text-[11.5px] font-medium text-muted-foreground">
          {vendedorNombre && <p className="truncate">{vendedorNombre}</p>}
          <p>{texto}</p>
        </div>

        {/* Action hint */}
        <div className="mt-2 text-[10.5px] text-muted-foreground italic">
          Toca el corazón para retirar
        </div>
      </div>
    </div>
  );
}
