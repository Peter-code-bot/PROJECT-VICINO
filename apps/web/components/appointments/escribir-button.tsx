"use client";

import Link from "next/link";
import { enlaceAlChat } from "@/lib/chat/entrada-chat";

/** Abre el chat con la otra persona de la cita: el que ya tengan, o uno nuevo. */
export function EscribirButton({ personaId }: { personaId: string }) {
  return (
    <Link
      {...enlaceAlChat({ vendedorId: personaId })}
      className="w-full inline-flex min-h-11 items-center justify-center rounded-full py-3 bg-card border border-border text-foreground font-semibold hover:bg-muted transition-colors"
    >
      Escribir
    </Link>
  );
}
