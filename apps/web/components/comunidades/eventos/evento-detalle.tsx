import Link from "next/link";
import { BadgeCheck, CalendarDays, Lock, MapPin, Navigation, Users } from "lucide-react";
import { ReportMenuButton } from "@/components/moderation/report-menu-button";
import { BotonRegresar } from "@/components/ui/boton-regresar";
import { acentuar } from "@/lib/comunidades/errores";
import { enlaceComoLlegar } from "@/lib/comunidades/eventos/como-llegar";
import {
  aEventoCalendario,
  estadoDelEvento,
  textoCupo,
  textoHorario,
  urlPublicaEvento,
  type DetalleEventoLeido,
} from "@/lib/comunidades/eventos/vista-evento";
import { EnlaceExterno } from "../enlace-externo";
import { AgregarCalendario } from "./agregar-calendario";
import { BotonAsistire } from "./boton-asistire";
import { CompartirEvento } from "./compartir-evento";
import { EtiquetaCancelado } from "./evento-tarjeta";
import { EventoMapa } from "./evento-mapa";
import { CLASE_BOTON_EVENTO } from "./estilos";

const CTA_PRIMARIO =
  "flex h-12 w-full items-center justify-center rounded-xl bg-[color:var(--brand)] font-semibold text-white shadow-[var(--shadow-glow)] transition-all hover:bg-[color:var(--brand-dark)]";
const CTA_SECUNDARIO =
  "flex h-12 w-full items-center justify-center rounded-xl bg-[color:var(--card-2)] font-semibold text-[color:var(--fg)] shadow-[inset_0_0_0_1px_var(--border)] transition-colors hover:shadow-[inset_0_0_0_1px_var(--brand-tint-strong)]";

interface EventoDetalleProps {
  evento: DetalleEventoLeido & { foto_url: string | null };
  /** La hora del servidor al pintar: decide "ya paso" una sola vez. */
  ahora: Date;
  /** Nombre publico del organizador verificado (D5), si aplica. */
  organizadorNombre?: string | null;
  /** Vista publica sin sesion: cambia "Asistiré" por CTA de registro/acceso. */
  accesoInvitado?: { registro: string; login: string } | null;
}

/**
 * La pagina de un evento (D11): foto, fecha y hora, lugar con mapa y "Cómo
 * llegar", cupo, "Asistiré" y "Agregar a mi calendario". Los comentarios son
 * los del hilo del evento y los pone la pagina debajo.
 *
 * Componente de servidor: el estado (cancelado, terminado, lleno) se decide
 * aqui con la hora del servidor y solo cruzan al cliente los botones.
 * Cancelado o terminado no ofrecen "Asistiré"; terminado tampoco el
 * calendario. Un cancelado conserva el .ics (STATUS:CANCELLED) y, sin punto en
 * el mapa (asi llega siempre sin sesion), no ofrece "Cómo llegar".
 */
export function EventoDetalle({ evento, ahora, organizadorNombre, accesoInvitado }: EventoDetalleProps) {
  const estado = estadoDelEvento(evento, ahora);
  const calendario = aEventoCalendario(evento, urlPublicaEvento(evento.community_id, evento.id));
  const horario = textoHorario(evento.inicia_at, evento.termina_at);
  const asistentes = Number.isFinite(evento.asistentes_count) ? evento.asistentes_count : 0;
  const cupo = typeof evento.cupo === "number" ? evento.cupo : null;
  const descripcion = typeof evento.descripcion === "string" ? evento.descripcion.trim() : "";
  const rutaComunidad = `/comunidades/${encodeURIComponent(evento.community_id)}`;
  const organizador = typeof organizadorNombre === "string" ? organizadorNombre.trim() : "";

  return (
    <article className="space-y-4 px-4">
      <div className="flex items-center gap-3 pt-3">
        {accesoInvitado ? (
          <BotonRegresar href="/?feed=comunidades&tab=descubrir" aria-label="Explorar comunidades" />
        ) : (
          <BotonRegresar href={`${rutaComunidad}/eventos`} aria-label="Volver a los eventos" />
        )}
        <div className="min-w-0 flex-1">
          <p className="text-[10.5px] font-bold uppercase tracking-[0.12em] text-[color:var(--brand-hi)]">Evento</p>
          <Link
            href={rutaComunidad}
            prefetch={accesoInvitado ? false : undefined}
            className="flex items-center gap-1 truncate font-heading text-[15px] font-bold text-[color:var(--fg)] hover:underline"
          >
            {evento.es_privada === true && <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
            <span className="truncate">{evento.community_nombre}</span>
          </Link>
          {organizador && (
            <p className="mt-0.5 inline-flex max-w-full items-center gap-1 text-xs font-medium text-[color:var(--fg-muted)]">
              <BadgeCheck className="h-3.5 w-3.5 shrink-0 text-[color:var(--brand-hi)]" aria-hidden="true" />
              <span className="truncate">Organiza {organizador}</span>
            </p>
          )}
        </div>
        {/* Reportar pide sesion, y quien dirige la comunidad puede cancelarlo. */}
        {!accesoInvitado && evento.soy_mando !== true && (
          <ReportMenuButton
            targetType="community_event"
            targetId={evento.id}
            targetLabel={evento.titulo}
            ariaLabel="Reportar evento"
          />
        )}
      </div>

      {evento.foto_url && (
        // <img> y no next/image: URL firmada de un bucket privado (ver post-card).
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={evento.foto_url}
          alt=""
          decoding="async"
          className="aspect-[2/1] w-full rounded-2xl bg-[color:var(--card-2)] object-cover"
        />
      )}

      <header className="space-y-1.5">
        {estado.cancelado && <EtiquetaCancelado />}
        <h1 className="break-words font-heading text-xl font-bold leading-tight text-[color:var(--fg)]">{evento.titulo}</h1>
      </header>

      <div className="space-y-3 text-sm text-[color:var(--fg)]">
        {horario && (
          <p className="flex items-start gap-2">
            <CalendarDays className="mt-0.5 h-4 w-4 shrink-0 text-[color:var(--fg-muted)]" aria-hidden="true" />
            <span>{horario}</span>
          </p>
        )}
        <div className="flex items-start gap-2">
          <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-[color:var(--fg-muted)]" aria-hidden="true" />
          <div className="min-w-0">
            <p className="break-words font-semibold">{evento.lugar_nombre}</p>
            {calendario.lugarDireccion && (
              <p className="break-words text-[color:var(--fg-muted)]">{calendario.lugarDireccion}</p>
            )}
          </div>
        </div>
        {calendario.lat !== null && calendario.lng !== null ? (
          <EventoMapa lat={calendario.lat} lng={calendario.lng} />
        ) : (
          !estado.cancelado && (
            <EnlaceExterno
              href={enlaceComoLlegar({ lat: null, lng: null, nombre: evento.lugar_nombre, direccion: calendario.lugarDireccion })}
              data-interaccion-control="como_llegar_evento"
              className={CLASE_BOTON_EVENTO}
            >
              <Navigation className="h-4 w-4" aria-hidden="true" />
              Cómo llegar
            </EnlaceExterno>
          )
        )}
        <p className="flex items-start gap-2">
          <Users className="mt-0.5 h-4 w-4 shrink-0 text-[color:var(--fg-muted)]" aria-hidden="true" />
          <span>{textoCupo(asistentes, cupo)}</span>
        </p>
      </div>

      {descripcion && (
        <p className="whitespace-pre-wrap break-words text-[14px] leading-relaxed text-[color:var(--fg)]">{descripcion}</p>
      )}

      {!estado.cancelado && !estado.terminado && (
        accesoInvitado ? (
          <section className="space-y-3 rounded-2xl bg-[color:var(--card)] p-4 shadow-[inset_0_0_0_1px_var(--border)]">
            <div className="space-y-1">
              <h2 className="font-heading text-[15px] font-bold text-[color:var(--fg)]">
                {estado.lleno ? "El cupo de este evento está lleno" : "Confirma tu asistencia en VICINO"}
              </h2>
              <p className="text-[13px] leading-relaxed text-[color:var(--fg-muted)]">
                Únete gratis a {evento.community_nombre}{" "}
                {estado.lleno
                  ? "para ver los comentarios y recibir avisos de sus próximos eventos."
                  : "para apartar tu lugar, recibir avisos si cambia el horario y ver los comentarios del evento."}
              </p>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Link href={accesoInvitado.registro} prefetch={false} className={CTA_PRIMARIO}>
                Crear cuenta gratis
              </Link>
              <Link href={accesoInvitado.login} prefetch={false} className={CTA_SECUNDARIO}>
                Ya tengo cuenta
              </Link>
            </div>
          </section>
        ) : (
          <BotonAsistire
            eventId={evento.id}
            asistire={evento.yo_asisto === true}
            lleno={estado.lleno}
            puedeAsistir={evento.soy_miembro === true}
          />
        )
      )}
      {estado.terminado && !estado.cancelado && (
        // El mismo texto que da la base a quien intenta marcar uno que ya paso.
        <p className="text-center text-sm text-[color:var(--fg-muted)]">{acentuar("Ese evento ya paso.")}</p>
      )}

      {evento.es_privada !== true && !estado.cancelado && (
        <CompartirEvento
          titulo={evento.titulo}
          comunidadNombre={evento.community_nombre}
          horario={horario}
          lugarNombre={evento.lugar_nombre}
          url={calendario.url}
        />
      )}

      {!estado.terminado && <AgregarCalendario evento={calendario} />}
    </article>
  );
}
