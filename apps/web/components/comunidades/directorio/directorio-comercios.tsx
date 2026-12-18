"use client";

import { useState, useTransition } from "react";
import { Loader2, Store } from "lucide-react";
import { MENSAJE_GENERICO } from "@/lib/comunidades/errores";
import {
  unirComercios,
  type ComercioDelDirectorio,
  type CursorDirectorio,
} from "@/lib/comunidades/directorio";
import { cargarMasComercios } from "@/app/(marketplace)/comunidades/acciones-directorio";
import { ComercioTarjeta } from "./comercio-tarjeta";

interface DirectorioComerciosProps {
  communityId: string;
  iniciales: ComercioDelDirectorio[];
  cursorInicial: CursorDirectorio | null;
  /** Lo que dice el estado vacio (depende de si quien mira puede aparecer). */
  mensajeVacio: string;
}

/**
 * La lista del directorio: la primera pagina llega del servidor y "Ver mas"
 * pide la siguiente con el cursor (nombre visible y user_id de la ultima). Un
 * error deja lo que ya esta en pantalla y ofrece reintentar.
 */
export function DirectorioComercios({ communityId, iniciales, cursorInicial, mensajeVacio }: DirectorioComerciosProps) {
  const [comercios, setComercios] = useState(iniciales);
  const [cursor, setCursor] = useState(cursorInicial);
  const [error, setError] = useState<string | null>(null);
  const [cargando, iniciar] = useTransition();

  function verMas() {
    if (!cursor) return;
    setError(null);
    iniciar(async () => {
      try {
        const r = await cargarMasComercios(communityId, cursor);
        if ("error" in r) {
          setError(r.error);
          return;
        }
        setComercios((actuales) => unirComercios(actuales, r.data.comercios));
        setCursor(r.data.cursor);
      } catch {
        setError(MENSAJE_GENERICO);
      }
    });
  }

  if (comercios.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
        <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[color:var(--card-2)] text-[color:var(--fg-muted)] shadow-[inset_0_0_0_1px_var(--border)]">
          <Store className="h-5 w-5" aria-hidden="true" />
        </span>
        <p className="font-heading text-[15px] font-bold text-[color:var(--fg)]">Todavía no hay comercios aquí</p>
        <p className="text-sm text-[color:var(--fg-muted)]">{mensajeVacio}</p>
      </div>
    );
  }

  return (
    <div>
      <ul className="space-y-3">
        {comercios.map((c) => (
          <li key={c.userId}>
            <ComercioTarjeta comercio={c} />
          </li>
        ))}
      </ul>

      {error && (
        <p role="alert" className="mt-4 text-center text-sm text-[color:var(--fg-muted)]">
          {error}
        </p>
      )}

      {cursor && (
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
      )}
    </div>
  );
}
