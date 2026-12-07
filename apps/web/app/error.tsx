"use client";

import { PAGINA_NO_CARGO } from "@/lib/textos-de-error";

export default function ErrorDePagina({ unstable_retry }: { error: Error & { digest?: string }; unstable_retry: () => void }) {
  return (
    <main className="mx-auto max-w-lg px-4 py-12 text-fg">
      <h1 className="font-heading text-xl font-semibold">{PAGINA_NO_CARGO.titulo}</h1>
      <p role="status" className="mt-3 text-muted-foreground">{PAGINA_NO_CARGO.detalle}</p>
      <button type="button" onClick={unstable_retry} className="mt-6 min-h-12 rounded-xl bg-primary px-5 py-3 font-semibold text-primary-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
        Reintentar
      </button>
    </main>
  );
}
