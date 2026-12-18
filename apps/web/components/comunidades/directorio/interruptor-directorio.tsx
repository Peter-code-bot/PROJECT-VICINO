"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Loader2, Store } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { MENSAJE_GENERICO } from "@/lib/comunidades/errores";
import { aparecerEnDirectorio } from "@/app/(marketplace)/comunidades/acciones-directorio";

interface InterruptorDirectorioProps {
  communityId: string;
  aparezco: boolean;
  puedoAparecer: boolean;
}

/**
 * "Aparecer en el directorio": el consentimiento de quien mira, solo para
 * esta comunidad. Nace apagado y se apaga solo si sale de la comunidad.
 * Sin modo vendedor no se puede encender (la base responde 22023), asi que se
 * ofrece activarlo; si ya estaba encendido, apagarlo siempre se puede.
 */
export function InterruptorDirectorio({ communityId, aparezco, puedoAparecer }: InterruptorDirectorioProps) {
  const router = useRouter();
  const [encendido, setEncendido] = useState(aparezco);
  const [guardando, iniciar] = useTransition();

  if (!puedoAparecer && !encendido) {
    return (
      <div className="flex items-start gap-3 rounded-2xl bg-[color:var(--card-2)] px-4 py-3 shadow-[inset_0_0_0_1px_var(--border)]">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[color:var(--brand-tint)] text-[color:var(--brand-hi)]">
          <Store className="h-4 w-4" aria-hidden="true" />
        </span>
        <p className="text-xs text-[color:var(--fg-muted)]">
          ¿Tienes un negocio? Activa tu modo vendedor para que tu tienda pueda aparecer aquí.{" "}
          <Link href="/empezar-a-vender" className="font-semibold text-[color:var(--brand-hi)] hover:underline">
            Empezar a vender
          </Link>
        </p>
      </div>
    );
  }

  function cambiar() {
    const deseado = !encendido;
    iniciar(async () => {
      try {
        const r = await aparecerEnDirectorio(communityId, deseado);
        if ("error" in r) {
          toast.error(r.error);
          return;
        }
        setEncendido(r.data.aparezco);
        toast.success(r.data.aparezco ? "Tu tienda ya aparece en el directorio" : "Tu tienda ya no aparece en el directorio");
        router.refresh();
      } catch {
        toast.error(MENSAJE_GENERICO);
      }
    });
  }

  return (
    <button
      type="button"
      role="switch"
      aria-checked={encendido}
      onClick={cambiar}
      disabled={guardando}
      className="flex w-full items-center gap-3 rounded-2xl bg-[color:var(--card-2)] px-4 py-3 text-left shadow-[inset_0_0_0_1px_var(--border)] transition-shadow hover:shadow-[inset_0_0_0_1px_var(--brand-hi)] disabled:opacity-70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--fg)]"
    >
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[color:var(--brand-tint)] text-[color:var(--brand-hi)]">
        {guardando ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Store className="h-4 w-4" aria-hidden="true" />}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="font-heading text-sm font-semibold text-[color:var(--fg)]">Aparecer en el directorio</span>
        <span className="text-xs text-[color:var(--fg-muted)]">
          {encendido
            ? "Los miembros de esta comunidad ven tu tienda y tus últimas publicaciones."
            : "Muestra tu tienda y tus últimas publicaciones a los miembros de esta comunidad."}
        </span>
      </span>
      <span
        aria-hidden="true"
        className={cn(
          "relative h-6 w-11 shrink-0 rounded-full transition-colors",
          encendido ? "bg-[color:var(--brand)]" : "bg-[color:var(--fg-dim)]/40",
        )}
      >
        <span
          className={cn(
            "absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform",
            encendido ? "translate-x-5" : "translate-x-0.5",
          )}
        />
      </span>
    </button>
  );
}
