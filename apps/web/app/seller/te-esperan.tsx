import type { ReactNode } from "react";
import Link from "next/link";
import { CalendarClock, ChevronRight, Handshake, MessageCircle, type LucideIcon } from "lucide-react";
import { citaPasada } from "@/lib/citas/pasada";
import { aUtcDesdePuebla, diaAnterior, diaSiguiente, formatoHoraPuebla, partesEnPuebla } from "@/lib/comunidades/eventos/hora-puebla";
import type { createClient } from "@/lib/supabase/server";

export interface Pendiente {
  href: string;
  texto: string;
  Icono: LucideIcon;
}

/** "hoy a las 4:00 p.m.", "mañana a las 9:30 a.m." o "el 28/12 a las 12:00 p.m.". */
function cuando(dia: string, hora: string, hoy: string): string {
  const [, mes, fecha] = dia.split("-");
  const cual = dia === hoy ? "hoy" : dia === diaSiguiente(hoy) ? "mañana" : `el ${fecha}/${mes}`;
  return `${cual} a las ${formatoHoraPuebla(aUtcDesdePuebla(dia, hora.slice(0, 5)))}`;
}

/** Lo que alguien espera de la tienda: mensajes sin leer, ventas que falta confirmar y citas próximas. */
export async function cargarPendientes(supabase: Awaited<ReturnType<typeof createClient>>, vendedorId: string): Promise<Pendiente[]> {
  const ahora = partesEnPuebla(new Date().toISOString());
  const [{ data: chats }, { data: ventas }, { data: agendadas }] = await Promise.all([
    supabase
      .from("chats")
      .select("id")
      .throwOnError()
      .eq("vendedor_id", vendedorId)
      .gt("no_leidos_vendedor", 0)
      .not("oculto_para_vendedor", "is", true),
    supabase
      .from("sale_confirmations")
      .select("id, chat_id")
      .throwOnError()
      .eq("seller_id", vendedorId)
      .eq("status", "pending_confirmation")
      .not("seller_confirmed", "is", true),
    supabase
      .from("appointments")
      .select("id, appointment_date, appointment_start, appointment_end")
      .throwOnError()
      .eq("seller_id", vendedorId)
      .eq("status", "confirmed")
      // Desde ayer: la de 23:30 a 00:30 sigue en curso pasada la medianoche.
      .gte("appointment_date", diaAnterior(ahora.fecha))
      .order("appointment_date", { ascending: true })
      .order("appointment_start", { ascending: true }),
  ]);

  const conversaciones = chats?.length ?? 0;
  const porConfirmar = ventas ?? [];
  const citas = (agendadas ?? []).filter((cita) => !citaPasada(cita, ahora));
  const primera = citas[0];
  const primeraCuando = primera && cuando(primera.appointment_date, primera.appointment_start, ahora.fecha);

  return [
    ...(conversaciones > 0
      ? [{
          href: "/chat",
          texto: conversaciones === 1 ? "Una conversación con mensajes nuevos" : `${conversaciones} conversaciones con mensajes nuevos`,
          Icono: MessageCircle,
        }]
      : []),
    ...(porConfirmar.length > 0
      ? [{
          href: porConfirmar.length === 1 && porConfirmar[0]?.chat_id ? `/chat/${porConfirmar[0].chat_id}` : "/seller/ventas",
          texto: porConfirmar.length === 1 ? "Una venta por confirmar" : `${porConfirmar.length} ventas por confirmar`,
          Icono: Handshake,
        }]
      : []),
    ...(primera
      ? [{
          href: citas.length === 1 ? `/citas/${primera.id}` : "/citas",
          texto: citas.length === 1 ? `Cita ${primeraCuando}` : `${citas.length} citas próximas: la primera, ${primeraCuando}`,
          Icono: CalendarClock,
        }]
      : []),
  ];
}

export function FilaDePendiente({ href, texto, Icono }: Pendiente) {
  return (
    // La raya va arriba y no con divide-y: mientras falta la última fila, abajo se pintaría una de más.
    <li className="border-t border-border/40 first:border-t-0">
      <Link href={href} className="flex min-h-14 items-center gap-3 px-4 py-3 transition-opacity hover:opacity-80 sm:px-5">
        <Icono className="h-5 w-5 shrink-0 text-brand-texto" aria-hidden />
        <span className="min-w-0 flex-1 text-sm font-semibold text-[color:var(--fg)]">{texto}</span>
        <ChevronRight className="h-5 w-5 shrink-0 text-[color:var(--fg-muted)]" aria-hidden />
      </Link>
    </li>
  );
}

/** Va antes que lo demás. Si nadie espera nada, no sale. `children`: la fila que llega después. */
export function TeEsperan({ pendientes, children }: { pendientes: Pendiente[]; children?: ReactNode }) {
  if (pendientes.length === 0) return null;
  return (
    <section aria-labelledby="te-esperan" className="space-y-3">
      <h2 id="te-esperan" className="font-heading text-base font-bold text-[color:var(--fg)] sm:text-lg">Te esperan</h2>
      <ul className="overflow-hidden rounded-[var(--r-xl)] bg-[color:var(--sidebar-bg)]">
        {pendientes.map((pendiente) => <FilaDePendiente key={pendiente.texto} {...pendiente} />)}
        {children}
      </ul>
    </section>
  );
}
