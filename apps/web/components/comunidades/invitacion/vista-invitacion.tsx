import Link from "next/link";
import { BadgeCheck, CalendarDays, Globe, Link2Off, Lock, MapPin, Users } from "lucide-react";
import { CommunityPhoto } from "@/components/comunidades/community-photo";
import type { CopyInvitacion } from "@/lib/comunidades/copy-invitacion";
import { BotonUnirme } from "./boton-unirme";

/**
 * Lo que pinta /comunidades/unirse/[token]. Componente de servidor: recibe
 * datos ya leidos y no importa nada de Supabase. Al cliente solo cruzan el
 * boton (con el token y si pide aprobacion) y la foto (con su URL firmada).
 */

export interface EventoInvitacion {
  titulo: string;
  /** ISO UTC, para <time dateTime>. */
  iniciaAt: string;
  /** Fecha y hora de Puebla, ya con formato ("24/12/2026, 7:30 p.m."). */
  cuando: string;
  lugar: string | null;
}

/** Solo existe con un enlace vigente: con cualquier otro estado la RPC no dice nada de la comunidad. */
export interface ComunidadInvitada {
  nombre: string;
  fotoUrl: string | null;
  categoria: string;
  esPrivada: boolean | null;
  miembros: number | null;
  organizador: string | null;
  evento: EventoInvitacion | null;
}

export type AccesoInvitacion =
  | { tipo: "ninguno" }
  | { tipo: "unirme"; token: string; pideAprobacion: boolean }
  /** Quien mira ya es parte: no hay nada que canjear. */
  | { tipo: "entrar"; communityId: string }
  | {
      tipo: "cuenta";
      /** null: con el enlace ya cerrado, una cuenta nueva no podria pasar. */
      registro: string | null;
      login: string;
    };

interface VistaInvitacionProps {
  aviso: CopyInvitacion;
  comunidad: ComunidadInvitada | null;
  acceso: AccesoInvitacion;
}

const ID_TITULO = "invitacion-titulo";

const CTA_PRIMARIO =
  "flex h-12 w-full items-center justify-center rounded-xl bg-[color:var(--brand)] font-semibold text-white shadow-[var(--shadow-glow)] transition-all hover:bg-[color:var(--brand-dark)]";
const CTA_SECUNDARIO =
  "flex h-12 w-full items-center justify-center rounded-xl bg-[color:var(--card-2)] font-semibold text-[color:var(--fg)] shadow-[inset_0_0_0_1px_var(--border)] transition-colors hover:shadow-[inset_0_0_0_1px_var(--brand-tint-strong)]";

/**
 * La forma es la misma en todos los estados (cabecera y debajo las acciones)
 * a proposito: canjear revalida y el servidor vuelve a pintar esta pagina en
 * la misma respuesta. Si el ultimo uso deja el enlace agotado, la cabecera
 * cambia, pero el boton sigue en su sitio y React conserva su estado (el
 * aviso de solicitud enviada no se pierde). Si el toque dio la entrada, aqui
 * ya sale "Entrar a la comunidad", que lleva al mismo sitio que ese toque.
 */
export function VistaInvitacion({ aviso, comunidad, acceso }: VistaInvitacionProps) {
  return (
    <div className="mx-auto w-full max-w-lg px-4 pb-28 pt-6">
      <section
        aria-labelledby={ID_TITULO}
        className="rounded-3xl bg-[color:var(--card)] p-5 shadow-[inset_0_0_0_1px_var(--border)]"
      >
        {comunidad ? (
          <CabeceraComunidad aviso={aviso} comunidad={comunidad} />
        ) : (
          <CabeceraAviso aviso={aviso} Icono={acceso.tipo === "entrar" ? Users : Link2Off} />
        )}
        <div className="mt-6">
          <Acciones acceso={acceso} />
        </div>
      </section>
    </div>
  );
}

function CabeceraComunidad({ aviso, comunidad }: { aviso: CopyInvitacion; comunidad: ComunidadInvitada }) {
  const { miembros } = comunidad;
  return (
    <header>
      <p className="text-[13px] font-semibold text-brand-texto">{aviso.titulo}</p>
      <div className="mt-3 flex items-center gap-3">
        <CommunityPhoto nombre={comunidad.nombre} url={comunidad.fotoUrl} className="h-20 w-20 shrink-0 rounded-xl" />
        <div className="min-w-0">
          <h1
            id={ID_TITULO}
            className="break-words font-heading text-[26px] font-bold leading-[1.15] tracking-tight text-[color:var(--fg)]"
          >
            {comunidad.nombre}
          </h1>
          <p className="mt-1 text-xs text-fg-muted">{comunidad.categoria}</p>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[13px] text-[color:var(--fg-muted)]">
        {comunidad.esPrivada !== null && <Privacidad esPrivada={comunidad.esPrivada} />}
        {miembros !== null && (
          <span className="inline-flex items-center gap-1">
            <Users className="h-4 w-4" aria-hidden="true" />
            {miembros} {miembros === 1 ? "persona" : "personas"}
          </span>
        )}
        {comunidad.organizador && (
          <span className="inline-flex min-w-0 items-center gap-1">
            <BadgeCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">Organiza {comunidad.organizador}</span>
          </span>
        )}
      </div>

      {comunidad.evento && <ProximoEvento evento={comunidad.evento} />}

      <p className="mt-4 text-[14.5px] leading-relaxed text-[color:var(--fg-muted)]">{aviso.texto}</p>
    </header>
  );
}

function Privacidad({ esPrivada }: { esPrivada: boolean }) {
  const Icono = esPrivada ? Lock : Globe;
  return (
    <span className="inline-flex items-center gap-1">
      <Icono className="h-4 w-4" aria-hidden="true" />
      {esPrivada ? "Privada" : "Pública"}
    </span>
  );
}

function ProximoEvento({ evento }: { evento: EventoInvitacion }) {
  return (
    <div className="mt-4 rounded-2xl bg-[color:var(--card-2)] p-3 shadow-[inset_0_0_0_1px_var(--border)]">
      <p className="text-[11px] font-bold uppercase tracking-[0.08em] text-[color:var(--fg-muted)]">Próximo evento</p>
      <p className="mt-1 break-words text-[15px] font-semibold text-[color:var(--fg)]">{evento.titulo}</p>
      <p className="mt-1.5 flex items-center gap-1.5 text-[13px] text-[color:var(--fg-muted)]">
        <CalendarDays className="h-4 w-4 shrink-0" aria-hidden="true" />
        <time dateTime={evento.iniciaAt}>{evento.cuando}</time>
      </p>
      {evento.lugar && (
        <p className="mt-1 flex items-start gap-1.5 text-[13px] text-[color:var(--fg-muted)]">
          <MapPin className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">{evento.lugar}</span>
        </p>
      )}
    </div>
  );
}

function CabeceraAviso({ aviso, Icono }: { aviso: CopyInvitacion; Icono: typeof Link2Off }) {
  return (
    <header className="text-center">
      <div className="mx-auto mb-5 flex h-16 w-16 items-center justify-center rounded-2xl bg-[color:var(--card-2)] text-[color:var(--fg-muted)] shadow-[inset_0_0_0_1px_var(--border)]">
        <Icono className="h-8 w-8" aria-hidden="true" />
      </div>
      <h1 id={ID_TITULO} className="font-heading text-xl font-bold text-[color:var(--fg)]">
        {aviso.titulo}
      </h1>
      <p className="mt-2 text-sm leading-relaxed text-[color:var(--fg-muted)]">{aviso.texto}</p>
    </header>
  );
}

/**
 * Con sesion, "Unirme" o "Pedir entrar" (la RPC decide), o la entrada si ya es parte. Sin sesion, crear cuenta o
 * entrar: los dos vuelven aqui por `next`. Sin enlace que canjear, a descubrir.
 * prefetch apagado: no hace falta pedir de antemano las paginas de acceso.
 */
function Acciones({ acceso }: { acceso: AccesoInvitacion }) {
  if (acceso.tipo === "unirme") return <BotonUnirme token={acceso.token} pideAprobacion={acceso.pideAprobacion} />;
  if (acceso.tipo === "entrar") {
    return (
      <Link href={`/comunidades/${acceso.communityId}`} className={CTA_PRIMARIO}>
        Entrar a la comunidad
      </Link>
    );
  }
  if (acceso.tipo === "cuenta") {
    return (
      <div className="flex flex-col gap-2.5">
        {acceso.registro && (
          <Link href={acceso.registro} prefetch={false} className={CTA_PRIMARIO}>
            Crear cuenta
          </Link>
        )}
        <Link href={acceso.login} prefetch={false} className={acceso.registro ? CTA_SECUNDARIO : CTA_PRIMARIO}>
          Ya tengo cuenta
        </Link>
      </div>
    );
  }
  return (
    <Link href="/?feed=comunidades&tab=descubrir" className={CTA_SECUNDARIO}>
      Ver comunidades cerca
    </Link>
  );
}
