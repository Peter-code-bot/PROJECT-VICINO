"use client";

import { FotoPublicacion } from "@/components/product/foto-publicacion";
import { VisibleVideo } from "@/components/product/visible-video";

import { useEffect, useRef, useState } from "react";
import { ImageOff } from "lucide-react";
import { cn } from "@/lib/utils";
import { fotoYaVista } from "@/lib/navigation/tarjeta-tocada";
import { isVideoUrl } from "@/lib/video-thumbnail";
import { ANCHO_FOTO_FICHA, FotoYaVista } from "./foto-ya-vista";

interface ProductGalleryCarouselProps {
  images: string[];
  title: string;
  // Reserved for future "preserve order" handling. Mobile carousel does not
  // honor colSpan/rowSpan but the prop is accepted so callers stay stable.
  savedSizes?: Array<{ colSpan: number; rowSpan: number }> | null;
  /**
   * A5.3: product id used to derive the view-transition-name on the
   * FIRST (or single) image. Pairs with the product-card image which
   * sets the same name just-in-time on click. Browser snapshots both,
   * detects the named pair, and animates the rectangle from card
   * position to hero position.
   *
   * For multi-image carousels: the name is applied only to slide 0
   * (the slide visible on landing) -- if the user swipes past it
   * before navigating back, the reverse animation will degrade
   * cleanly (no name match -> default fade). Out of scope for A5.3.
   */
  productId?: string;
}

/**
 * Un item del carrusel. Hasta ahora este archivo renderizaba <Image> de forma
 * incondicional, así que un .mp4 en galeria_imagenes llegaba al optimizador de
 * next/image y el slide quedaba en blanco (el detalle desktop nunca tuvo el
 * bug porque product-gallery.tsx sí discrimina).
 *
 * Mismo patrón que components/product/product-gallery.tsx:115-121 — el poster
 * sale de la convención de path, y si el _thumb.jpg no existe el browser
 * simplemente no pinta poster, que es el comportamiento de preload="metadata".
 *
 * `playsInline` es un añadido deliberado sobre ese patrón, no una divergencia
 * casual: sin él iOS Safari fuerza reproducción a pantalla completa al tocar,
 * lo que rompe el snap-scroll del carrusel. El detalle desktop no lo necesita.
 */
function CarouselMedia({ src, alt, eager }: { src: string; alt: string; eager: boolean }) {
  if (isVideoUrl(src)) {
    return (
      <VisibleVideo
        // El fragmento #t=0.1 fuerza al navegador a pintar ese fotograma. Es el
        // mismo truco que ya usa product-gallery.tsx para los videos sin thumb.
        // Sustituye al poster, que a partir del commit 2 tendria otra forma que
        // el video y produciria un salto al arrancar.
        src={`${src}#t=0.1`}
        controls
        playsInline
        preload="metadata"
        className="h-full w-full object-contain bg-black"
      />
    );
  }
  return (
    <>
      <FotoYaVista src={src} />
      <FotoPublicacion
        src={src}
        alt={alt}
        fill
        sizes={ANCHO_FOTO_FICHA}
        priority={eager}
        loading={eager ? "eager" : "lazy"}
        className="object-cover"
        // Si la foto pequeña de la tarjeta ya se ve debajo, se queda esa.
        hueco={fotoYaVista(src) ? null : (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-card-2 text-fg-muted">
            <ImageOff className="h-8 w-8 opacity-60" aria-hidden />
            <span className="text-sm">Foto no disponible</span>
          </div>
        )}
      />
    </>
  );
}

export function ProductGalleryCarousel({ images, title, productId }: ProductGalleryCarouselProps) {
  const heroTransitionName = productId ? `product-hero-${productId}` : undefined;
  const containerRef = useRef<HTMLDivElement>(null);
  const slideRefs = useRef<Array<HTMLDivElement | null>>([]);
  const [activeIdx, setActiveIdx] = useState(0);

  useEffect(() => {
    if (images.length <= 1) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && entry.intersectionRatio >= 0.55) {
            const raw = entry.target.getAttribute("data-idx");
            const idx = raw === null ? Number.NaN : Number(raw);
            if (!Number.isNaN(idx)) setActiveIdx(idx);
          }
        }
      },
      { root: containerRef.current, threshold: [0.55] },
    );
    for (const slide of slideRefs.current) {
      if (slide) observer.observe(slide);
    }
    return () => observer.disconnect();
  }, [images.length]);

  function scrollToIdx(idx: number) {
    const slide = slideRefs.current[idx];
    if (slide) {
      slide.scrollIntoView({ behavior: "smooth", inline: "start", block: "nearest" });
    }
  }

  if (images.length === 0) {
    return (
      <div className="aspect-[4/3] w-full max-h-[300px] bg-card-2 border-b border-border flex flex-col items-center justify-center gap-2 text-fg-muted">
        <ImageOff className="h-8 w-8 opacity-60" aria-hidden />
        <span className="text-sm">Sin imágenes</span>
      </div>
    );
  }

  const single = images.length === 1 ? images[0] : null;
  if (single) {
    return (
      <div
        className="foto-sin-menu relative aspect-square w-full overflow-hidden bg-card-2"
        onDragStart={(event) => event.preventDefault()}
        style={heroTransitionName ? { viewTransitionName: heroTransitionName } : undefined}
      >
        <CarouselMedia src={single} alt={title} eager />
      </div>
    );
  }

  return (
    <div
      className="relative aspect-square w-full"
      role="region"
      aria-roledescription="carrusel"
      aria-label={`Galeria de ${title}`}
    >
      <div
        ref={containerRef}
        className="no-scrollbar h-full w-full overflow-x-auto snap-x snap-mandatory flex"
      >
        {images.map((src, idx) => (
          <div
            key={`${src}-${idx}`}
            ref={(el) => {
              slideRefs.current[idx] = el;
            }}
            data-idx={idx}
            className="foto-sin-menu relative h-full w-full shrink-0 snap-center bg-card-2"
            onDragStart={(event) => event.preventDefault()}
            style={
              // A5.3: only slide 0 receives the view-transition-name.
              // Slide 0 is what the user sees on landing -- the
              // shared-element pair with the card image above.
              idx === 0 && heroTransitionName
                ? { viewTransitionName: heroTransitionName }
                : undefined
            }
            role="group"
            aria-roledescription="diapositiva"
            aria-label={`Imagen ${idx + 1} de ${images.length}`}
          >
            <CarouselMedia
              src={src}
              alt={`${title} imagen ${idx + 1}`}
              eager={idx === 0}
            />
          </div>
        ))}
      </div>

      <div className="pointer-events-none absolute bottom-3 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1.5">
        {images.map((_, idx) => (
          <button
            key={idx}
            type="button"
            onClick={() => scrollToIdx(idx)}
            aria-label={`Ir a imagen ${idx + 1}`}
            aria-current={idx === activeIdx ? "true" : undefined}
            className={cn(
              "pointer-events-auto h-1.5 rounded-full transition-all duration-200",
              idx === activeIdx
                ? "w-[18px] bg-white shadow"
                : "w-1.5 bg-white/50",
            )}
          />
        ))}
      </div>

      <div className="pointer-events-none absolute bottom-3 right-3 z-10 rounded-full bg-black/40 px-2 py-0.5 text-[11px] font-medium text-white backdrop-blur-sm">
        {activeIdx + 1} / {images.length}
      </div>
    </div>
  );
}
