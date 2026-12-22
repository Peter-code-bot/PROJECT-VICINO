"use client";

import type { ErrorInfo } from "next/error";
import Link from "next/link";
import { cn } from "@/lib/utils";

const accion =
  "flex min-h-12 w-full items-center justify-center rounded-2xl px-4 py-3 text-sm font-semibold " +
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";

/** La orden no se pudo leer. Quien vuelve del banco no sabe si pago: puede reintentar o verlo en el chat. */
export default function PagarError({ retry }: ErrorInfo) {
  return (
    <div role="alert" className="mx-auto max-w-lg space-y-4 px-4 py-8">
      <h1 className="font-heading text-2xl font-bold text-[color:var(--fg)]">No pudimos cargar tu pago</h1>
      <p className="text-sm text-[color:var(--fg)]">Intenta de nuevo. También puedes ver cómo va en el chat de la venta.</p>
      <button type="button" onClick={() => retry()} className={cn(accion, "bg-brand text-white")}>
        Reintentar
      </button>
      <Link href="/chat" className={cn(accion, "border border-border bg-card")}>
        Ir a mis mensajes
      </Link>
    </div>
  );
}
