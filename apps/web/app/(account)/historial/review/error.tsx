"use client";

import { useTransition } from "react";
import type { ErrorInfo } from "next/error";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { historialHref, parseHistorialLocation } from "@/lib/historial/navigation";
import { useReportarPantallaDeError } from "@/lib/observability/use-reportar-pantalla-de-error";

export default function ReviewError({ error, retry }: ErrorInfo) {
  useReportarPantallaDeError(error);
  const params = useSearchParams();
  // `retry` vuelve a pedir la página dentro de una transición: esta sigue pendiente hasta que la respuesta llega.
  const [reintentando, startTransition] = useTransition();
  const location = parseHistorialLocation({
    ...Object.fromEntries(params.entries()),
    tab: params.get("tab") ?? (params.get("type") === "buyer_to_seller" ? "compras" : "ventas"),
  });
  return (
    <div role="alert" className="w-full min-w-0 max-w-lg mx-auto px-4 pt-[calc(env(safe-area-inset-top)+1.5rem)] pb-[calc(env(safe-area-inset-bottom)+1.5rem)] space-y-4">
      <p>No pudimos cargar los datos de la reseña. Intenta de nuevo.</p>
      {/* Sin `disabled` ni apagarlo: sin señal tarda, y tiene que leerse que sigue intentando. */}
      <button type="button" aria-disabled={reintentando} onClick={() => { if (!reintentando) startTransition(() => retry()); }} className="min-h-11 text-brand-texto">
        {reintentando ? "Reintentando…" : "Reintentar"}
      </button>
      <Link href={historialHref(location)} className="min-h-11 flex items-center text-brand-texto">Volver al historial</Link>
    </div>
  );
}
