"use client";

import { useTransition } from "react";
import type { ErrorInfo } from "next/error";
import { useReportarPantallaDeError } from "@/lib/observability/use-reportar-pantalla-de-error";
import { PAGINA_NO_CARGO } from "@/lib/textos-de-error";

export default function ErrorDePagina({ error, retry }: ErrorInfo) {
  useReportarPantallaDeError(error);
  // `retry` vuelve a pedir la página dentro de una transición: esta sigue pendiente hasta que la respuesta llega.
  const [reintentando, startTransition] = useTransition();
  return (
    <main className="mx-auto max-w-lg px-4 py-12 text-fg">
      <h1 className="font-heading text-xl font-semibold">{PAGINA_NO_CARGO.titulo}</h1>
      <p role="status" className="mt-3 text-muted-foreground">{PAGINA_NO_CARGO.detalle}</p>
      {/* Sin `disabled` ni apagarlo: sin señal tarda, y tiene que leerse que sigue intentando. */}
      <button type="button" aria-disabled={reintentando} onClick={() => { if (!reintentando) startTransition(() => retry()); }} className="mt-6 min-h-12 rounded-xl bg-primary px-5 py-3 font-semibold text-primary-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
        {reintentando ? "Reintentando…" : "Reintentar"}
      </button>
    </main>
  );
}
