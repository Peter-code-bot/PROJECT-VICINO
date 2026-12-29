"use client";

import useEmblaCarousel from "embla-carousel-react";
import { useEffect, useState, type ReactNode } from "react";
import { useSessionUI } from "@/components/layout/session-data-provider";

interface FilaRecordadaProps {
  /** Qué fila es: con este nombre se guarda su posición, y no lo comparten dos filas. */
  clave: string;
  children: ReactNode;
}

/**
 * Una fila de tarjetas que se desliza y recuerda por dónde iba: quien abre una y regresa la vuelve a ver.
 *
 * Va aparte de quien pinta las tarjetas para que guardar la posición no las pinte todas otra vez: React no
 * repite unos `children` que son los mismos.
 */
export function FilaRecordada({ clave, children }: FilaRecordadaProps) {
  const [posicion, guardarPosicion] = useSessionUI(clave, 0);
  const [alAbrir] = useState(posicion);
  const [ref, embla] = useEmblaCarousel({ align: "start", dragFree: true, startIndex: alAbrir });

  useEffect(() => {
    if (!embla) return;
    const guardar = () => guardarPosicion(embla.selectedScrollSnap());
    embla.on("select", guardar);
    return () => { embla.off("select", guardar); };
  }, [embla, guardarPosicion]);

  return (
    <div className="-mx-4 overflow-hidden px-4" ref={ref} data-no-page-swipe>
      <div className="flex gap-3">{children}</div>
    </div>
  );
}
