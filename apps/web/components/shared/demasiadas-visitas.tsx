"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";

/** Una página pública cuya conexión llegó al tope de visitas. Lo que se quería ver sigue ahí: solo hay que esperar. */
export function DemasiadasVisitas() {
  const router = useRouter();
  const [reintentando, startTransition] = useTransition();
  return (
    <div className="mx-auto max-w-lg px-4 py-12 text-fg">
      <h1 className="font-heading text-xl font-semibold">Hay muchas visitas desde tu conexión</h1>
      <p role="status" className="mt-3 text-muted-foreground">Espera un momento y vuelve a intentar.</p>
      <button
        type="button"
        aria-disabled={reintentando}
        onClick={() => { if (!reintentando) startTransition(() => router.refresh()); }}
        className="mt-6 min-h-12 rounded-xl bg-primary px-5 py-3 font-semibold text-primary-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
      >
        {reintentando ? "Reintentando…" : "Reintentar"}
      </button>
    </div>
  );
}
