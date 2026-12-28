"use client";

import { ChevronRight, Inbox } from "lucide-react";
import Link from "@/components/auth/auth-link";
import { useMisSolicitudes } from "@/hooks/use-mis-solicitudes";
import { useRequestReturnScroll } from "@/hooks/use-request-return-scroll";
import type { MiSolicitud } from "@/lib/solicitudes/mis-solicitudes";
import { MIS_SOLICITUDES } from "@/lib/solicitudes/request-navigation";
import { VolverAPedir } from "./volver-a-pedir";

function Cargando() {
  return (
    <div role="status" aria-label="Cargando tus solicitudes" className="grid gap-3 md:grid-cols-2">
      {[1, 2, 3].map((i) => <div key={i} className="h-24 animate-pulse rounded-2xl bg-bg-elev-2" />)}
    </div>
  );
}

function NoCargaron({ onReintentar }: { onReintentar: () => void }) {
  return (
    <div role="alert" className="py-6 text-sm text-fg">
      <p>No pudimos cargar tus solicitudes.</p>
      <button type="button" className="mt-2 min-h-11 underline underline-offset-4" onClick={onReintentar}>Reintentar</button>
    </div>
  );
}

function Vacio({ onPedir }: { onPedir: () => void }) {
  return (
    <div className="py-12 text-center">
      <Inbox className="mx-auto mb-3 h-7 w-7 text-fg-muted" aria-hidden="true" />
      <p className="font-heading text-base font-bold text-fg">Todavía no has pedido nada.</p>
      <p className="mt-1 text-sm text-fg-muted">Aquí van a estar tus solicitudes, también las vencidas y las cerradas.</p>
      <button type="button" onClick={onPedir} data-interaccion-control="abrir_crear_solicitud" className="mt-5 min-h-11 rounded-full bg-primary px-6 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90">
        Pedir algo
      </button>
    </div>
  );
}

function Fila({ solicitud, userId, onAbrir, onPublicada }: { solicitud: MiSolicitud; userId: string; onAbrir: () => void; onPublicada: () => void }) {
  const { id, title, abierta, comoEsta, ofertas } = solicitud;
  return (
    <li className="rounded-2xl product-card-custom">
      <Link
        href={`/solicitudes/${id}?returnTo=${encodeURIComponent(MIS_SOLICITUDES)}`}
        onClick={onAbrir}
        className="flex items-center gap-3 rounded-2xl p-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg!"
      >
        <span className="min-w-0 flex-1">
          <span className="line-clamp-2 break-words font-heading text-base font-bold text-fg">{title}</span>
          <span className="mt-1 block text-sm text-fg-muted">
            {comoEsta} · {ofertas === 0 ? "Sin ofertas" : ofertas === 1 ? "1 oferta" : `${ofertas} ofertas`}
          </span>
        </span>
        <ChevronRight className="h-5 w-5 shrink-0 text-fg-muted" aria-hidden="true" />
      </Link>
      {!abierta && <div className="px-4 pb-4"><VolverAPedir solicitud={solicitud} userId={userId} alPublicar={onPublicada} /></div>}
    </li>
  );
}

interface MisSolicitudesProps {
  userId: string;
  /** Cambia al publicar otra. */
  revision: number;
  /** Se acaba de elegir: empieza arriba, y no donde se quedó otra vez. */
  fresh: boolean;
  onPedir: () => void;
  onPublicada: () => void;
}

/** Todo lo que ha pedido esta cuenta: lo abierto, lo vencido y lo cerrado. No hace falta ubicación. */
export function MisSolicitudes({ userId, revision, fresh, onPedir, onPublicada }: MisSolicitudesProps) {
  const { solicitudes, hayMas, cargando, error, cargarMas, reintentar } = useMisSolicitudes(userId, revision);
  const guardarAltura = useRequestReturnScroll(`mias:${userId}`, fresh);
  if (!solicitudes) return error ? <NoCargaron onReintentar={reintentar} /> : <Cargando />;
  if (solicitudes.length === 0) return <Vacio onPedir={onPedir} />;
  return (
    <section aria-label="Mis solicitudes">
      <ul className="grid gap-3 md:grid-cols-2">
        {solicitudes.map((solicitud) => <Fila key={solicitud.id} solicitud={solicitud} userId={userId} onAbrir={guardarAltura} onPublicada={onPublicada} />)}
      </ul>
      {error && <NoCargaron onReintentar={reintentar} />}
      {hayMas && !error && (
        <button type="button" disabled={cargando} onClick={cargarMas} className="mt-4 min-h-11 w-full rounded-xl border border-border px-4 py-2 text-sm disabled:opacity-50">
          {cargando ? "Cargando…" : "Cargar más solicitudes"}
        </button>
      )}
    </section>
  );
}
