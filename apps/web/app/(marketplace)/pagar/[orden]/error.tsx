"use client";

import { useEffect, useState } from "react";
import type { ErrorInfo } from "next/error";
import Link from "next/link";
import { Loader2 } from "lucide-react";
import { TOPE_ACCION_MS } from "@/lib/auth/con-tope";
import { useReportarPantallaDeError } from "@/lib/observability/use-reportar-pantalla-de-error";
import { cn } from "@/lib/utils";

const accion =
  "flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold " +
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";

/**
 * Los `retry` que ya se usaron. Si la pagina vuelve a fallar, React monta esta pantalla de nuevo y lo que recordaba se
 * pierde; pero Next le da el mismo `retry` mientras siga el mismo limite de error, y otro al abrir otro pago.
 */
const usados = new WeakSet<ErrorInfo["retry"]>();

/** La orden no se pudo leer. Quien vuelve del banco no sabe si pago: puede reintentar o verlo en el chat. */
export default function PagarError({ error, retry }: ErrorInfo) {
  useReportarPantallaDeError(error);
  const [sigueSinCargar, setSigueSinCargar] = useState(() => usados.has(retry));
  const [reintentando, setReintentando] = useState(false);

  // Si nadie contesta no queda girando: se puede volver a tocar, como en las demas acciones.
  useEffect(() => {
    if (!reintentando) return;
    const reloj = setTimeout(() => {
      setReintentando(false);
      setSigueSinCargar(true);
    }, TOPE_ACCION_MS);
    return () => clearTimeout(reloj);
  }, [reintentando]);

  function reintentar() {
    if (reintentando) return;
    usados.add(retry);
    setReintentando(true);
    retry();
  }

  return (
    <div role="alert" className="mx-auto max-w-lg space-y-4 px-4 py-8">
      <h1 className="font-heading text-2xl font-bold text-[color:var(--fg)]">No pudimos cargar tu pago</h1>
      <p className="text-sm text-[color:var(--fg)]">
        {sigueSinCargar
          ? "Sigue sin cargar. Espera un momento e intenta de nuevo, o mira cómo va en el chat de la venta."
          : "Intenta de nuevo. También puedes ver cómo va en el chat de la venta."}
      </p>
      {/* Sin `disabled` ni apagarlo: mientras tarda se tiene que leer y no soltar el foco. */}
      <button type="button" aria-disabled={reintentando} onClick={reintentar} className={cn(accion, "bg-brand text-white")}>
        {reintentando && <Loader2 size={16} aria-hidden className="animate-spin" />}
        {reintentando ? "Reintentando…" : "Reintentar"}
      </button>
      <Link href="/chat" className={cn(accion, "border border-border bg-card")}>
        Ir a mis mensajes
      </Link>
    </div>
  );
}
