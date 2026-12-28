"use client";

import { useState, type ReactElement } from "react";

/**
 * Una foto chica que al tocarla crece en su sitio, y al volver a tocarla se encoge. No abre otra
 * capa: así sirve igual en una página que dentro del cajón de reseñas.
 */
export function FotoQueCrece({ src, alt }: { readonly src: string; readonly alt: string }): ReactElement {
  const [grande, setGrande] = useState(false);
  return (
    <button
      type="button"
      aria-expanded={grande}
      onClick={() => setGrande((antes) => !antes)}
      className={`overflow-hidden rounded-xl focus-visible:ring-2 focus-visible:ring-brand ${grande ? "w-full cursor-zoom-out" : "h-24 w-24 cursor-zoom-in"}`}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- next/image tira la pagina si la URL es de otro dominio */}
      <img src={src} alt={alt} loading="lazy" className={grande ? "max-h-[70vh] w-full object-contain" : "h-24 w-24 object-cover"} />
    </button>
  );
}
