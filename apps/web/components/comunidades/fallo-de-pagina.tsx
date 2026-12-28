"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";

/** «Reintentar» para lo que la pagina lee en el servidor, con lo que paso si no lo dice ya un titulo. */
export function FalloDePagina({ error }: { error?: string }) {
  const router = useRouter();
  const [reintentando, startTransition] = useTransition();
  return (
    <div className="space-y-3 py-6 text-center text-sm">
      {error && <p role="alert" className="text-[color:var(--fg-muted)]">{error}</p>}
      {/* Sin `disabled`: le quitaria el foco a quien usa teclado o lector de pantalla. */}
      <button
        type="button"
        aria-disabled={reintentando}
        onClick={() => { if (!reintentando) startTransition(() => router.refresh()); }}
        className="min-h-12 px-4 font-semibold text-[color:var(--fg)] underline"
      >
        {reintentando ? "Reintentando…" : "Reintentar"}
      </button>
    </div>
  );
}
