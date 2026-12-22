"use client";

import { useCallback, useState, type ReactNode } from "react";
import Image, { type ImageProps } from "next/image";

interface FotoPublicacionProps extends Omit<ImageProps, "src" | "onError"> {
  src: string | null | undefined;
  /** Lo que se ve cuando no hay foto. */
  hueco: ReactNode;
}

/**
 * La foto de una publicación en una tarjeta. Si no hay, o si ya no existe, se
 * ve el hueco: una foto que da 404 dejaba el icono de imagen rota.
 */
export function FotoPublicacion({ src, alt, hueco, ...resto }: FotoPublicacionProps): ReactNode {
  const [rota, setRota] = useState<string | null>(null);
  // Estable: next/image vuelve a poner el src cada vez que cambia onError.
  const alFallar = useCallback(() => setRota(src ?? null), [src]);

  if (!src || src === rota) return hueco;
  return <Image {...resto} src={src} alt={alt} onError={alFallar} />;
}
