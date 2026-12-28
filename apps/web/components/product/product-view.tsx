"use client";

import { useEffect, useRef } from "react";
import { behaviorCaptureEnabled } from "@/lib/metricas/flags";
import { recordListingOpen } from "@/lib/metricas/capture";
import { esCanal, type Canal } from "@/lib/publicaciones/enlace-de-canal";

/** El canal del enlace por el que se llegó. De uno que no es de la lista solo se dice que es otro. */
function canalDeLlegada(): Canal | undefined {
  const canal = new URLSearchParams(window.location.search).get("utm_source");
  if (!canal) return undefined;
  return esCanal(canal) ? canal : "otro";
}

/** Count a visible mounted listing, independent of RSC prefetch and tab resume. */
export function ProductView({ productId }: { productId: string }) {
  const counted = useRef<string | null>(null);
  useEffect(() => {
    const record = () => {
      if (document.visibilityState !== "visible" || counted.current === productId) return;
      counted.current = productId;
      // Preserve the accumulated legacy counter; the new stream has its own
      // coverage and never supplies a historical replacement for that total.
      if (behaviorCaptureEnabled()) recordListingOpen(productId);
      // Qué cuenta lo decide el servidor. Si no se puede, quien mira la ficha no se entera.
      void fetch("/api/publicaciones/visita", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ publicacion: productId, canal: canalDeLlegada() }),
        keepalive: true,
      }).catch(() => {});
    };
    record();
    document.addEventListener("visibilitychange", record);
    return () => document.removeEventListener("visibilitychange", record);
  }, [productId]);
  return null;
}
