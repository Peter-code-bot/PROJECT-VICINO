"use client";

import { useRef, useState, type ReactNode } from "react";
import { Clock } from "lucide-react";
import { formatRelativeTime } from "@vicino/shared";
import { BotonActualizar } from "@/components/shared/boton-actualizar";

/** Un aviso que escribe la base sobre una venta por confirmar. Como los de pago, no se responde ni se reporta. */
export function AvisoDeVenta({ texto, creadoAt, children }: { texto: string; creadoAt: string | null; children?: ReactNode }) {
  return (
    <div className="mx-auto flex max-w-sm flex-col items-center gap-1 rounded-2xl bg-card-2 px-3 py-2 text-center text-xs text-fg-muted">
      <p className="inline-flex items-center gap-1.5 font-medium text-fg">
        <Clock size={14} aria-hidden className="shrink-0" />
        <span className="min-w-0 break-words">{texto}</span>
      </p>
      {creadoAt && <span suppressHydrationWarning className="text-[10px]">{formatRelativeTime(creadoAt)}</span>}
      {children}
    </div>
  );
}

/** Abre el formulario con los datos de la venta que venció. `alPedir` devuelve por qué no se pudo, o null. */
export function BotonVolverAPedir({ alPedir, disabled = false }: { alPedir: () => Promise<string | null>; disabled?: boolean }) {
  const [abriendo, setAbriendo] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // El segundo toque de un doble toque llega antes de que el botón se repinte apagado.
  const ocupado = useRef(false);

  async function pedir() {
    if (ocupado.current) return;
    ocupado.current = true;
    setAbriendo(true);
    setError(null);
    try {
      setError(await alPedir());
    } finally {
      ocupado.current = false;
      setAbriendo(false);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => void pedir()}
        disabled={disabled || abriendo}
        data-interaccion-control="abrir_confirmacion_venta"
        className="inline-flex min-h-12 w-full items-center justify-center rounded-xl border border-border bg-card px-3 py-2 text-sm font-semibold text-brand-texto focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:opacity-50"
      >
        {abriendo ? "Abriendo…" : "Volver a pedir confirmación"}
      </button>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      {error && <BotonActualizar mensaje={error} />}
    </>
  );
}
