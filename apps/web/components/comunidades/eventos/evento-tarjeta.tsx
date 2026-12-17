import type { ReactNode } from "react";
import Link from "next/link";
import { CalendarDays, MapPin, Users } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  fechaCorta,
  rutaEvento,
  textoCupo,
  textoHorario,
  type EventoConFoto,
} from "@/lib/comunidades/eventos/vista-evento";

interface EventoTarjetaProps {
  /** Fila de eventos_de_comunidad o eventos_de_publicaciones, con su foto firmada si la hay. */
  evento: EventoConFoto;
  communityId: string;
  /** Para el muro: fila horizontal, sin la foto ancha. */
  compacta?: boolean;
}

/** Dia grande y mes corto, en hora de Puebla. Decorativo: la fecha completa va en texto. */
function CuadroFecha({ iso }: { iso: string }) {
  const fecha = fechaCorta(iso);
  return (
    <div
      aria-hidden="true"
      className="flex h-14 w-14 shrink-0 flex-col items-center justify-center rounded-xl bg-[color:var(--brand-tint)] text-[color:var(--brand-hi)]"
    >
      <span className="font-heading text-xl font-bold leading-none">{fecha?.dia ?? "–"}</span>
      <span className="mt-0.5 text-[11px] font-bold uppercase tracking-wide">{fecha?.mes ?? ""}</span>
    </div>
  );
}

/** La misma etiqueta en la tarjeta y en la pagina del evento. */
export function EtiquetaCancelado() {
  return (
    <span className="inline-flex rounded-full bg-red-500/10 px-2 py-0.5 text-[11px] font-bold text-red-600 dark:text-red-400">
      Cancelado
    </span>
  );
}

function Dato({ icono: Icono, children }: { icono: typeof MapPin; children: ReactNode }) {
  return (
    <p className="flex min-w-0 items-center gap-1.5 text-xs text-[color:var(--fg-muted)]">
      <Icono className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span className="truncate">{children}</span>
    </p>
  );
}

/**
 * Tarjeta de un evento: foto, fecha y hora de Puebla, lugar, cupo y
 * asistentes, y "Cancelado" si aplica. Toda la tarjeta lleva a la pagina del
 * evento. No usa la hora actual (ni "ya paso"): asi el HTML del servidor y el
 * del cliente son el mismo donde sea que se pinte.
 */
export function EventoTarjeta({ evento, communityId, compacta = false }: EventoTarjetaProps) {
  const cancelado = typeof evento.cancelado_at === "string" && evento.cancelado_at.length > 0;
  const asistentes = Number.isFinite(evento.asistentes_count) ? evento.asistentes_count : 0;
  const cupo = typeof evento.cupo === "number" ? evento.cupo : null;
  // En la tarjeta solo el inicio: el rango completo va en la pagina del evento.
  const cuando = textoHorario(evento.inicia_at, null);
  const foto = evento.foto_url ?? null;

  return (
    <Link
      href={rutaEvento(communityId, evento.id)}
      className="block overflow-hidden rounded-2xl bg-[color:var(--card)] shadow-[inset_0_0_0_1px_var(--border)] transition-shadow hover:shadow-[inset_0_0_0_1px_var(--brand-hi)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--fg)]"
    >
      {!compacta && foto && (
        // <img> y no next/image: URL firmada de un bucket privado (ver post-card).
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={foto}
          alt=""
          loading="lazy"
          decoding="async"
          className="aspect-[2/1] w-full bg-[color:var(--card-2)] object-cover"
        />
      )}
      <div className={cn("flex gap-3", compacta ? "p-3" : "p-3.5")}>
        {compacta && foto ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={foto}
            alt=""
            loading="lazy"
            decoding="async"
            className="h-14 w-14 shrink-0 rounded-xl bg-[color:var(--card-2)] object-cover"
          />
        ) : (
          <CuadroFecha iso={evento.inicia_at} />
        )}
        <div className="min-w-0 flex-1 space-y-1">
          {cancelado && <EtiquetaCancelado />}
          <p
            className={cn(
              "break-words font-heading font-bold text-[color:var(--fg)]",
              compacta ? "truncate text-[14px]" : "line-clamp-2 text-[15px]",
            )}
          >
            {evento.titulo}
          </p>
          {cuando && <Dato icono={CalendarDays}>{cuando}</Dato>}
          <Dato icono={MapPin}>{evento.lugar_nombre}</Dato>
          <Dato icono={Users}>{textoCupo(asistentes, cupo)}</Dato>
        </div>
      </div>
    </Link>
  );
}
