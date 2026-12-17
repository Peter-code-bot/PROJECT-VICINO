"use client";

import { useId, useState, useTransition } from "react";
import { ChevronDown, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { MENSAJE_GENERICO } from "@/lib/comunidades/errores";
import type { EventoConFoto } from "@/lib/comunidades/eventos/vista-evento";
import { cargarEventos } from "@/app/(marketplace)/comunidades/acciones-eventos";
import { EventoTarjeta } from "./evento-tarjeta";

/**
 * "Eventos pasados" de la lista: se piden la primera vez que alguien abre la
 * seccion (cargarEventos con pasados = true), no al pintar la pagina. Cerrar
 * y volver a abrir no los pide otra vez; un error ofrece reintentar.
 */
export function EventosPasados({ communityId }: { communityId: string }) {
  const idPanel = useId();
  const [abierto, setAbierto] = useState(false);
  const [eventos, setEventos] = useState<EventoConFoto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cargando, iniciar] = useTransition();

  function cargar() {
    setError(null);
    iniciar(async () => {
      try {
        const r = await cargarEventos(communityId, true);
        if ("error" in r) setError(r.error);
        else setEventos(r.data);
      } catch {
        setError(MENSAJE_GENERICO);
      }
    });
  }

  function alternar() {
    const abrir = !abierto;
    setAbierto(abrir);
    if (abrir && eventos === null && !cargando) cargar();
  }

  return (
    <section className="mt-6 px-4">
      <h2>
        <button
          type="button"
          onClick={alternar}
          aria-expanded={abierto}
          aria-controls={idPanel}
          className="flex min-h-11 w-full items-center justify-between gap-2 rounded-xl text-left font-heading text-[15px] font-bold text-[color:var(--fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--fg)]"
        >
          Eventos pasados
          <ChevronDown
            className={cn("h-5 w-5 shrink-0 text-[color:var(--fg-muted)] transition-transform", abierto && "rotate-180")}
            aria-hidden="true"
          />
        </button>
      </h2>
      <div id={idPanel} hidden={!abierto} className="mt-2">
        {cargando ? (
          <div role="status" className="flex justify-center py-6">
            <Loader2 className="h-5 w-5 animate-spin text-[color:var(--fg-muted)]" aria-hidden="true" />
            <span className="sr-only">Cargando eventos pasados</span>
          </div>
        ) : error ? (
          <p className="py-6 text-center text-sm text-[color:var(--fg-muted)]">
            {error}{" "}
            <button type="button" onClick={cargar} className="font-semibold text-[color:var(--brand-hi)] hover:underline">
              Reintentar
            </button>
          </p>
        ) : eventos && eventos.length === 0 ? (
          <p className="py-6 text-center text-sm text-[color:var(--fg-muted)]">No hay eventos pasados.</p>
        ) : eventos ? (
          <ul className="space-y-3">
            {eventos.map((evento) => (
              <li key={evento.id}>
                <EventoTarjeta evento={evento} communityId={communityId} />
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </section>
  );
}
