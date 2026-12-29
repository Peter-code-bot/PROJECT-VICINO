"use client";

import useEmblaCarousel from "embla-carousel-react";
import { useEffect, useState, type ReactNode } from "react";

interface FilaRecordadaProps {
  /** Qué fila es: con este nombre se guarda su posición, y no lo comparten dos filas. */
  clave: string;
  children: ReactNode;
}

/**
 * Por qué tarjeta iba cada fila. Vive en la memoria de la página y no en la de la sesión: sin cuenta, tocar una tarjeta
 * lleva a «Iniciar sesión», donde esa otra se borra. Solo se escribe al deslizar, nunca en el servidor.
 */
const posiciones = new Map<string, number>();

/** Una fila de tarjetas que se desliza y recuerda por dónde iba: quien abre una y regresa la vuelve a ver. */
export function FilaRecordada({ clave, children }: FilaRecordadaProps) {
  const [alAbrir] = useState(() => posiciones.get(clave) ?? 0);
  const [ref, embla] = useEmblaCarousel({ align: "start", dragFree: true, startIndex: alAbrir });

  useEffect(() => {
    if (!embla) return;
    const guardar = () => { posiciones.set(clave, embla.selectedScrollSnap()); };
    embla.on("select", guardar);
    return () => { embla.off("select", guardar); };
  }, [embla, clave]);

  return (
    <div className="-mx-4 overflow-hidden px-4" ref={ref} data-no-page-swipe>
      <div className="flex gap-3">{children}</div>
    </div>
  );
}
