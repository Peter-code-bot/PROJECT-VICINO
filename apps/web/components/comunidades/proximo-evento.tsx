import Link from "next/link";
import { CalendarDays, ChevronRight } from "lucide-react";
import type { EventoConFoto } from "@/lib/comunidades/eventos/vista-evento";
import { EventoTarjeta } from "./eventos/evento-tarjeta";

interface ProximoEventoProps {
  /**
   * El primer evento que sigue sin cancelar (primerEventoSinCancelar), con su
   * foto firmada. null si no hay ninguno o si su lectura fallo: entonces va
   * solo el enlace a "Eventos".
   */
  evento: EventoConFoto | null;
  communityId: string;
}

/**
 * Los eventos, arriba del muro: el enlace a "Eventos" siempre (la pagina solo
 * pinta este bloque para quien ve los eventos de la comunidad) y la tarjeta
 * del proximo cuando lo hay. La tarjeta es un enlace entero: va suelta, y el
 * enlace a "Eventos" es su hermano, nunca su hijo.
 */
export function ProximoEvento({ evento, communityId }: ProximoEventoProps) {
  const enlace = (
    <Link
      href={`/comunidades/${encodeURIComponent(communityId)}/eventos`}
      // h-9 con el after: llega a los 44 px de area tactil sin agrandar la pastilla.
      className="relative inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-[color:var(--card-2)] px-3 text-[13px] font-semibold text-brand-texto shadow-[inset_0_0_0_1px_var(--border)] transition-colors after:absolute after:inset-x-0 after:-inset-y-1 after:content-[''] hover:bg-[color:var(--border)]/20 hover:text-[color:var(--fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--fg)]"
    >
      <CalendarDays className="h-4 w-4" aria-hidden="true" />
      Eventos
      <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
    </Link>
  );

  if (!evento) return <div className="mb-3 px-4">{enlace}</div>;

  return (
    <section aria-labelledby="proximo-evento" className="mb-3 px-4">
      <div className="mb-2 flex items-center justify-between gap-3">
        <h2 id="proximo-evento" className="font-heading text-[15px] font-bold text-[color:var(--fg)]">
          Próximo evento
        </h2>
        {enlace}
      </div>
      <EventoTarjeta evento={evento} communityId={communityId} />
    </section>
  );
}
