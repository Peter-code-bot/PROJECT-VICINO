"use client";

import type { ReactNode } from "react";
import Image from "next/image";
import { usePathname } from "next/navigation";
import { useMuroSesion } from "@/components/auth/muro-sesion";
import { SkeletonLineas } from "@/components/shared/loading-skeletons";
import { PriceDisplay } from "@/components/shared/price-display";
import { tarjetaTocada } from "@/lib/navigation/tarjeta-tocada";
import { priceFallbackLabel } from "@/lib/price-mode";
import { cn } from "@/lib/utils";
import { isVideoUrl } from "@/lib/video-thumbnail";
import { ANCHO_FOTO_FICHA, FotoYaVista } from "./foto-ya-vista";

/**
 * La ficha mientras llega del servidor: la foto, el título y el precio que la
 * tarjeta tocada ya enseñaba, en el sitio donde van a quedar. Sin tarjeta (enlace
 * directo, recarga, otra pantalla) se ve `children`, el esqueleto.
 */
export function FichaEnCamino({ children }: { children: ReactNode }): ReactNode {
  const tarjeta = tarjetaTocada(usePathname());
  const { haySesion } = useMuroSesion();
  if (!tarjeta?.imagen) return children;
  const { imagen, titulo, precio, modoPrecio, unidadPrecio } = tarjeta;

  return (
    <div className="mx-auto max-w-4xl md:min-h-dvh md:py-8">
      <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">Cargando la publicación</span>
      {/* 84 px: lo que en computadora ocupan arriba la ruta de navegación y su espacio. */}
      <div className="grid grid-cols-1 md:mt-[84px] md:gap-10 lg:grid-cols-[1.1fr_1fr]">
        <div className="relative aspect-square overflow-hidden bg-card-2 md:aspect-[4/3] md:rounded-3xl">
          {isVideoUrl(imagen) ? (
            <div className="skeleton h-full w-full" />
          ) : (
            <>
              <FotoYaVista src={imagen} />
              <Image src={imagen} alt="" fill sizes={ANCHO_FOTO_FICHA} priority className="object-cover" />
            </>
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-5 px-4 py-5 md:p-0">
          <div aria-hidden="true" className="esqueleto-demorado">
            <div className="h-4 w-32 skeleton rounded-md" />
          </div>
          <div className="flex flex-col gap-4 md:gap-3">
            {/* h1 como en la ficha, que le da la misma letra. 52 px: lo que en computadora
                ocupan el botón de compartir y su espacio; 82, con el de reportar. */}
            <h1 className={cn("break-words font-display text-[26px] font-semibold leading-tight text-fg md:text-3xl", haySesion ? "md:mr-[82px]" : "md:mr-[52px]")}>
              {titulo}
            </h1>
            <PriceDisplay amount={precio} unidad={unidadPrecio} fallback={priceFallbackLabel(modoPrecio)} size="lg" className="text-3xl md:text-4xl" />
          </div>
          <div aria-hidden="true" className="esqueleto-demorado space-y-5">
            <div className="h-16 w-full skeleton rounded-2xl" />
            <div className="h-16 w-full skeleton rounded-2xl" />
            <SkeletonLineas n={3} />
          </div>
        </div>
      </div>
    </div>
  );
}
