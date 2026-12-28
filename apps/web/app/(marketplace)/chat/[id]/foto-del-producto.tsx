"use client";

import { useCallback, useState, type ReactNode } from "react";
import { Package } from "lucide-react";

/** La foto en el encabezado del chat. Sin foto va `children`; si no carga, un icono y no la imagen rota. */
export function FotoDelProducto({ src, children }: { src: string | null; children: ReactNode }) {
  const [rota, setRota] = useState<string | null>(null);
  // La que fallo antes de que la pagina empezara a responder ya no avisa con onError.
  const alPoner = useCallback((img: HTMLImageElement | null) => {
    if (img?.complete && img.naturalWidth === 0) setRota(src);
  }, [src]);

  if (!src) return children;
  if (src === rota) return <Package className="h-4 w-4 text-[color:var(--fg-muted)]" aria-hidden="true" />;
  // eslint-disable-next-line @next/next/no-img-element -- mide 32 px y puede ser la portada de un video
  return <img ref={alPoner} src={src} alt="" onError={() => setRota(src)} className="h-full w-full object-cover" />;
}
