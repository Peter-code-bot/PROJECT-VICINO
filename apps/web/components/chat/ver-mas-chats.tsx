"use client";

import { Loader2 } from "lucide-react";

interface VerMasChatsProps {
  cargando: boolean;
  /** Por que no llegaron los que faltan. El boton los vuelve a pedir. */
  error: string | null;
  verMas(): void;
}

/** El final de la lista de chats mientras falten por traer. */
export function VerMasChats({ cargando, error, verMas }: VerMasChatsProps) {
  return (
    <>
      {error && <p role="alert" className="mt-4 text-center text-sm text-[color:var(--fg-muted)]">{error}</p>}
      <div className="mt-4 flex justify-center">
        <button
          type="button"
          onClick={verMas}
          disabled={cargando}
          className="inline-flex h-11 items-center gap-2 rounded-full bg-[color:var(--card-2)] px-5 text-sm font-semibold text-[color:var(--fg)] shadow-[inset_0_0_0_1px_var(--border)] transition-colors hover:bg-[color:var(--border)]/20 disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--fg)]"
        >
          {cargando && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
          {error ? "Reintentar" : "Ver más"}
        </button>
      </div>
    </>
  );
}
