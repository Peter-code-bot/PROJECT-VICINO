"use client";

import type { ReactNode } from "react";
import { fotoYaVista } from "@/lib/navigation/tarjeta-tocada";

/**
 * Con qué ancho se pide la foto principal de la ficha. Lo comparten las dos
 * galerías y lo que se adelanta al tocar la tarjeta: si uno cambia, la misma foto
 * baja dos veces. En computadora su columna no pasa de 448 px.
 */
export const ANCHO_FOTO_FICHA = "(min-width: 1024px) 448px, 100vw";

/** La foto que la tarjeta tocada ya tenía, debajo de la grande mientras esta baja. */
export function FotoYaVista({ src }: { src: string }): ReactNode {
  const vista = fotoYaVista(src);
  if (!vista) return null;
  // eslint-disable-next-line @next/next/no-img-element -- la dirección exacta que ya bajó la tarjeta; next/image pediría otro ancho.
  return <img src={vista} alt="" className="absolute inset-0 h-full w-full object-cover" />;
}
