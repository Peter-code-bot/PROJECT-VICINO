"use client";

import { useEffect, useTransition, type CSSProperties } from "react";
import type { ErrorInfo } from "next/error";
import { reportarError } from "@/lib/observability/reportar";
import { PAGINA_NO_CARGO } from "@/lib/textos-de-error";

/** Los colores son los del teléfono, claro u oscuro: los de la app viven en una hoja que quizá no cargó. */
const PANTALLA: CSSProperties = {
  colorScheme: "light dark",
  margin: 0,
  background: "Canvas",
  color: "CanvasText",
  fontFamily: "system-ui, sans-serif",
};
const TOCABLE: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  minHeight: 48,
  boxSizing: "border-box",
  padding: "12px 20px",
  border: "1px solid CanvasText",
  borderRadius: 12,
  font: "inherit",
  fontWeight: 600,
  textDecoration: "none",
  cursor: "pointer",
};

/** Sustituye al marco entero cuando es el marco lo que falla: no usa proveedores, estilos ni enlaces de la app. */
export default function ErrorDeTodo({ error, retry }: ErrorInfo) {
  // Como en app/error.tsx: sigue pendiente hasta que la respuesta llega.
  const [reintentando, startTransition] = useTransition();
  useEffect(() => {
    reportarError(error);
  }, [error]);

  return (
    <html lang="es">
      <head>
        <title>{PAGINA_NO_CARGO.titulo}</title>
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
      </head>
      <body style={PANTALLA}>
        <main style={{ maxWidth: 512, margin: "0 auto", padding: "calc(48px + env(safe-area-inset-top)) 16px 48px" }}>
          <h1 style={{ margin: 0, fontSize: "1.25rem", lineHeight: 1.4 }}>{PAGINA_NO_CARGO.titulo}</h1>
          <p role="status" style={{ margin: "12px 0 24px", lineHeight: 1.5 }}>{PAGINA_NO_CARGO.detalle}</p>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
            <button
              type="button"
              aria-disabled={reintentando}
              onClick={() => { if (!reintentando) startTransition(() => retry()); }}
              style={{ ...TOCABLE, background: "CanvasText", color: "Canvas" }}
            >
              {reintentando ? "Reintentando…" : "Reintentar"}
            </button>
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- el enrutador también pudo fallar: se pide la página de nuevo */}
            <a href="/" style={{ ...TOCABLE, color: "CanvasText" }}>Ir al inicio</a>
          </div>
        </main>
      </body>
    </html>
  );
}
