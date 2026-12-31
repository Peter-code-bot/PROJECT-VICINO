"use client";

import { FotoPublicacion } from "@/components/product/foto-publicacion";
import { VisibleVideo } from "@/components/product/visible-video";

import { useRef, useState } from "react";
import { useBodyScrollLock } from "@/hooks/use-body-scroll-lock";
import { useCerrarConEscape } from "@/hooks/use-cerrar-con-escape";
import { useFocoEnVentana } from "@/hooks/use-foco-en-ventana";
import { useRouter } from "next/navigation";
import { ImageOff, Play, Pencil, Save, X, ChevronLeft, ChevronRight } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { guardarDisenoDeGaleria } from "@/app/(marketplace)/vender/guardar-galeria";
import { conTope } from "@/lib/auth/con-tope";
import { fotoYaVista } from "@/lib/navigation/tarjeta-tocada";
import { sinLanzar } from "@/lib/sin-lanzar";
import { derivedThumbnailUrl, isVideoUrl as isVideo } from "@/lib/video-thumbnail";
import { ANCHO_FOTO_FICHA, FotoYaVista } from "./foto-ya-vista";

/**
 * Grid-cell video preview. Tries the path-convention thumbnail (uploaded
 * alongside new videos in Phase 8 onward) via <img>; falls back to a
 * <video src="...#t=0.1"> first-frame render when the thumb 404s, which
 * covers legacy videos uploaded before the thumbnail pipeline existed.
 */
function VideoGridThumbnail({ url }: { url: string }) {
  const [thumbFailed, setThumbFailed] = useState(false);
  return (
    <>
      {!thumbFailed ? (
        // eslint-disable-next-line @next/next/no-img-element -- Storage URLs aren't whitelisted for next/image; the gallery uses raw <img> for media-grid items.
        <img
          src={derivedThumbnailUrl(url)}
          alt=""
          loading="lazy"
          onError={() => setThumbFailed(true)}
          className="w-full h-full object-cover"
        />
      ) : (
        <VisibleVideo
          src={`${url}#t=0.1`}
          preload="metadata"
          muted
          playsInline
          className="w-full h-full object-cover"
        />
      )}
      <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
        <Play className="w-8 h-8 text-white drop-shadow-lg fill-white/90" />
      </div>
    </>
  );
}

/** Lo que se ve si la foto no carga. Si la pequeña de la tarjeta ya se ve debajo, no se pone y se queda esa. */
const HUECO = (
  <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-card px-2 text-center text-muted-foreground dark:bg-neutral-900">
    <ImageOff className="h-8 w-8 opacity-60" aria-hidden />
    <span className="text-sm">Foto no disponible</span>
  </div>
);

/** La foto a pantalla completa. Va con <img>, a su tamaño, y no con FotoPublicacion, que usa next/image. */
function FotoAmpliada({ src, alt }: { src: string; alt: string }) {
  const [rota, setRota] = useState<string | null>(null);
  if (src === rota) {
    return (
      <div className="flex flex-col items-center gap-2 text-white">
        <ImageOff className="h-10 w-10 opacity-60" aria-hidden />
        <span className="text-base">Foto no disponible</span>
      </div>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element -- se amplía el archivo original, no una copia del tamaño de la pantalla.
    <img src={src} alt={alt} draggable={false} onError={() => setRota(src)} className="foto-sin-menu max-w-full max-h-[90vh] object-contain" onClick={(e) => e.stopPropagation()} />
  );
}

// `type` y no `interface` a proposito: gallery_sizes es una columna jsonb y
// TypeScript solo da indice implicito a los ALIAS de tipo de objeto, no a
// las interfaces. Con `interface`, ImageSize[] no es asignable a Json y el
// unico arreglo seria un cast, que es justo lo que este lote prohibe.
type ImageSize = {
  colSpan: number;
  rowSpan: number;
};

const SIZE_PRESETS = [
  { label: "S", colSpan: 1, rowSpan: 1 },
  { label: "M", colSpan: 2, rowSpan: 1 },
  { label: "L", colSpan: 2, rowSpan: 2 },
  { label: "XL", colSpan: 3, rowSpan: 2 },
] as const;

interface ProductGalleryProps {
  images: string[];
  title: string;
  isOwner?: boolean;
  productId?: string;
  savedSizes?: ImageSize[] | null;
}

export function ProductGallery({
  images,
  title,
  isOwner = false,
  productId,
  savedSizes,
}: ProductGalleryProps) {
  const defaultSizes = images.map((_, i) => ({
    colSpan: i === 0 ? 3 : 1,
    rowSpan: i === 0 ? 2 : 1,
  }));
  const [editImages, setEditImages] = useState<string[]>(images);
  const [sizes, setSizes] = useState<ImageSize[]>(savedSizes ?? defaultSizes);
  const [originalImages, setOriginalImages] = useState<string[]>(images);
  const [originalSizes, setOriginalSizes] = useState<ImageSize[]>(sizes);
  const [editMode, setEditMode] = useState(false);
  const [guardando, setGuardando] = useState(false);
  // El estado de React llega tarde para un doble toque: el ref corta el segundo.
  const enCurso = useRef(false);
  const [lightbox, setLightbox] = useState<number | null>(null);
  useBodyScrollLock(lightbox !== null);
  useCerrarConEscape(lightbox !== null, () => setLightbox(null));
  const ventanaRef = useRef<HTMLDivElement>(null);
  useFocoEnVentana(lightbox !== null, ventanaRef);
  const router = useRouter();

  function swapImages(from: number, to: number) {
    const ni = [...editImages];
    const ns = [...sizes];
    [ni[from], ni[to]] = [ni[to]!, ni[from]!];
    [ns[from], ns[to]] = [ns[to]!, ns[from]!];
    setEditImages(ni);
    setSizes(ns);
  }

  if (images.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-64 text-muted-foreground rounded-xl bg-card dark:bg-neutral-900">
        <span className="text-4xl mb-2">📷</span>
        <span className="text-sm">Sin imagen</span>
      </div>
    );
  }

  if (images.length === 1) {
    const url = images[0]!;
    return (
      <div
        className="foto-sin-menu relative aspect-[4/3] md:rounded-3xl overflow-hidden bg-card dark:bg-neutral-900 border-x-0 md:border border-border/40"
        onDragStart={(event) => event.preventDefault()}
      >
        {isVideo(url) ? (
          // Reproductor completo. Sin poster a proposito: el fragmento #t=0.1
          // pinta el primer fotograma con la forma real del video, mientras que
          // el _thumb.jpg pasa a ser cuadrado para el feed.
          <VisibleVideo
            src={`${url}#t=0.1`}
            controls
            preload="metadata"
            className="w-full h-full object-contain bg-black"
          />
        ) : (
          <>
            <FotoYaVista src={url} />
            <FotoPublicacion src={url} alt={title} fill className="object-cover" sizes={ANCHO_FOTO_FICHA} priority hueco={fotoYaVista(url) ? null : HUECO} />
          </>
        )}
      </div>
    );
  }

  async function handleSave() {
    if (enCurso.current) return;
    enCurso.current = true;
    setGuardando(true);
    try {
      if (productId) {
        // Si la respuesta no llega, pudo guardarse. Repetir manda lo mismo, así que
        // no hace daño; y sin refresh, que sin red recarga la página y borra lo acomodado.
        const { error } = await sinLanzar(
          conTope(guardarDisenoDeGaleria({
            id: productId,
            fotos: editImages,
            antes: originalImages,
            tamanos: editImages.map((_, i) => sizes[i] ?? { colSpan: 1, rowSpan: 1 }),
          })),
          "No sabemos si se guardó el diseño de la galería. Toca Guardar otra vez.",
        );
        if (error) {
          // No salimos de edit mode: el reacomodo y la portada siguen vivos en
          // `editImages`/`sizes` y el vendedor puede reintentar Guardar.
          toast.error(error);
          return;
        }
        // Fuera de edit mode el grid pinta la prop `images` (server), no
        // `editImages`. Sin refresh el reacomodo recién guardado se ve revertido.
        router.refresh();
      }
      setEditMode(false);
    } finally {
      enCurso.current = false;
      setGuardando(false);
    }
  }

  return (
    <div className="space-y-2">
      <div className="grid grid-cols-3 gap-1.5 auto-rows-[140px] md:rounded-xl overflow-hidden">
        {(editMode ? editImages : images).map((url, i) => {
          const size = sizes[i] ?? { colSpan: 1, rowSpan: 1 };
          return (
            <div
              key={i}
              className={cn("foto-sin-menu relative overflow-hidden cursor-pointer", editMode && "border-2 border-dashed border-primary/40")}
              onDragStart={(event) => event.preventDefault()}
              style={{ gridColumn: `span ${Math.min(size.colSpan, 3)}`, gridRow: `span ${size.rowSpan}` }}
              onClick={() => !editMode && setLightbox(i)}
            >
              {isVideo(url) ? (
                <VideoGridThumbnail url={url} />
              ) : (
                <>
                  <FotoYaVista src={url} />
                  <FotoPublicacion src={url} alt={title} fill className="object-cover" sizes={i === 0 ? ANCHO_FOTO_FICHA : "(max-width:768px) 100vw, 50vw"} hueco={fotoYaVista(url) ? null : HUECO} />
                </>
              )}
              {editMode && (
                <>
                  {/* En una columna de un teléfono caben justo un renglón de flechas y dos de tamaños, de 44 px cada uno. */}
                  <div className="absolute inset-0 flex items-end justify-center bg-black/50">
                    <div role="group" aria-label={`Tamaño de la foto ${i + 1}`} className="flex flex-wrap justify-center gap-x-1">
                      {SIZE_PRESETS.map((p) => {
                        const elegido = size.colSpan === p.colSpan && size.rowSpan === p.rowSpan;
                        return (
                          <button key={p.label} type="button" disabled={guardando} aria-pressed={elegido}
                            onClick={(e) => { e.stopPropagation(); const u = [...sizes]; u[i] = { colSpan: p.colSpan, rowSpan: p.rowSpan }; setSizes(u); }}
                            className={cn("h-11 w-11 shrink-0 rounded-md text-xs font-bold transition-colors disabled:opacity-50",
                              elegido ? "bg-primary text-primary-foreground" : "bg-white/20 text-white hover:bg-white/40")}>
                            {p.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  {/* Position number */}
                  <div className="pointer-events-none absolute top-1 right-1 z-20 w-5 h-5 rounded-full bg-black/70 text-white text-[10px] flex items-center justify-center font-bold">
                    {i + 1}
                  </div>
                  {/* Reorder arrows */}
                  <div className="absolute top-0 left-0 z-10 flex">
                    {i > 0 && (
                      <button type="button" disabled={guardando} aria-label={`Mover la foto ${i + 1} a la izquierda`} onClick={(e) => { e.stopPropagation(); swapImages(i, i - 1); }}
                        className="h-11 w-11 shrink-0 rounded-md bg-black/70 text-white flex items-center justify-center hover:bg-black/90 disabled:opacity-50">
                        <ChevronLeft className="w-4 h-4" aria-hidden />
                      </button>
                    )}
                    {i < editImages.length - 1 && (
                      <button type="button" disabled={guardando} aria-label={`Mover la foto ${i + 1} a la derecha`} onClick={(e) => { e.stopPropagation(); swapImages(i, i + 1); }}
                        className="h-11 w-11 shrink-0 rounded-md bg-black/70 text-white flex items-center justify-center hover:bg-black/90 disabled:opacity-50">
                        <ChevronRight className="w-4 h-4" aria-hidden />
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>
          );
        })}
      </div>

      {isOwner && !editMode && (
        <button onClick={() => { setOriginalSizes([...sizes]); setOriginalImages([...editImages]); setEditMode(true); }}
          className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors">
          <Pencil className="w-3 h-3" /> Editar diseño
        </button>
      )}

      {editMode && (
        <div className="flex gap-2">
          <button onClick={handleSave} disabled={guardando}
            className="flex-1 py-2 rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 text-sm font-medium transition-colors flex items-center justify-center gap-1.5 disabled:opacity-50">
            <Save className="w-3.5 h-3.5" /> {guardando ? "Guardando…" : "Guardar"}
          </button>
          <button onClick={() => { setSizes([...originalSizes]); setEditImages([...originalImages]); setEditMode(false); }} disabled={guardando}
            className="flex-1 py-2 rounded-lg border border-border text-sm text-muted-foreground hover:text-foreground transition-colors flex items-center justify-center gap-1.5 disabled:opacity-50">
            <X className="w-3.5 h-3.5" /> Cancelar
          </button>
        </div>
      )}

      {lightbox !== null && (
        <div
          className="fixed inset-0 z-50 bg-black/90 flex items-center justify-center p-4"
          onClick={() => setLightbox(null)}
          // Visor a pantalla completa: modal, para que el cromo nativo de iOS no quede encima.
          data-modal-open="true"
          ref={ventanaRef}
          role="dialog"
          aria-modal="true"
          aria-label="Visor de fotos"
        >
          <button type="button" aria-label="Cerrar" className="absolute top-[calc(1rem+env(safe-area-inset-top))] right-4 text-white/70 hover:text-white after:absolute after:-inset-1.5 after:content-['']" onClick={() => setLightbox(null)}>
            <X className="w-8 h-8" />
          </button>
          {isVideo(images[lightbox]!) ? (
            /* object-contain, igual que su hermano <img> de la linea de abajo.
               Era la unica de las cuatro superficies de galeria sin object-fit
               declarado: la regla acordada es cover en rejillas y tarjetas,
               contain en detalle y lightbox, y la misma para <video> que para
               <img>. Sin declararlo, un video con proporciones distintas de las
               de la caja se estiraba en vez de encajar. */
            <VisibleVideo
              src={images[lightbox]}
              controls
              playsInline
              preload="metadata"
              className="max-w-full max-h-[90vh] object-contain"
              onClick={(e) => e.stopPropagation()}
            />
          ) : (
            <FotoAmpliada src={images[lightbox]!} alt={title} />
          )}
        </div>
      )}
    </div>
  );
}
