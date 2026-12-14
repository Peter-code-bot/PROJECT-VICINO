import Link from "next/link";
import { ChevronRight } from "lucide-react";
import type { EventoConFoto } from "@/lib/comunidades/eventos/vista-evento";
import { EventoTarjeta } from "./eventos/evento-tarjeta";

interface ProximoEventoProps {
  /** La primera fila de eventos_de_comunidad (los que no han terminado, cancelados incluidos), con su foto firmada. */
  evento: EventoConFoto;
  communityId: string;
}

/**
 * El evento que sigue, arriba del muro, con el enlace a la lista completa.
 * La tarjeta es un enlace entero: va suelta, nunca dentro de otro enlace, y
 * "Ver todos los eventos" es su hermano, no su hijo.
 */
export function ProximoEvento({ evento, communityId }: ProximoEventoProps) {
  return (
    <section aria-labelledby="proximo-evento" className="mb-3">
      <div className="mb-2 flex items-center justify-between gap-3">
        <h2 id="proximo-evento" className="font-heading text-[15px] font-bold text-[color:var(--fg)]">
          Próximo evento
        </h2>
        <Link
          href={`/comunidades/${encodeURIComponent(communityId)}/eventos`}
          className="-my-2 inline-flex min-h-11 shrink-0 items-center gap-0.5 text-xs font-semibold text-[color:var(--brand-hi)] hover:underline"
        >
          Ver todos los eventos
          <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
        </Link>
      </div>
      <EventoTarjeta evento={evento} communityId={communityId} />
    </section>
  );
}
