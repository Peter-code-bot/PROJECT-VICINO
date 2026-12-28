import { cache } from "react";
import { headers } from "next/headers";
import type { Metadata } from "next";
import { publicProfileName } from "@vicino/shared";
import { notFound, redirect } from "next/navigation";
import * as Sentry from "@sentry/nextjs";
import { createClient } from "@/lib/supabase/server";
import { enforce, getClientIp, paginaRateLimit } from "@/lib/rate-limit";
import { loginPara } from "@/lib/auth/acceso-invitado";
import { destinoAutenticadoSeguro } from "@/lib/auth/destino-seguro";
import { HiloConservado } from "@/components/comunidades/hilo-conservado";
import { HiloPublicacion } from "@/components/comunidades/hilo-publicacion";
import { FalloDePagina } from "@/components/comunidades/fallo-de-pagina";
import { ComunidadNoDisponible } from "@/components/comunidades/no-disponible";
import { DemasiadasVisitas } from "@/components/shared/demasiadas-visitas";
import { EventoDetalle } from "@/components/comunidades/eventos/evento-detalle";
import { conFotosFirmadas, leerHiloDeEvento } from "@/lib/comunidades/eventos/leer-eventos";
import { leerEventoPublico } from "@/lib/comunidades/eventos/leer-evento-publico";
import {
  estadoDelEvento,
  rutaEvento,
  textoHorario,
  urlPublicaEvento,
  type DetalleEventoLeido,
} from "@/lib/comunidades/eventos/vista-evento";

interface Props {
  params: Promise<{ id: string; eventId: string }>;
}

export const dynamic = "force-dynamic";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * La lectura publica, una por peticion y con el limite por IP de las demas
 * paginas publicas (el .ics tiene el suyo). En su propio cubo: el enlace de un
 * evento lo abre una sala entera desde la misma Wi-Fi, y eso no debe dejar sin
 * inicio a nadie.
 */
const leerEventoPublicoDelRequest = cache(async (id: string, eventId: string) => {
  const freno = await enforce(paginaRateLimit, `evento:${getClientIp(await headers())}`);
  if (!freno.ok) return { estado: "tope" as const };
  return leerEventoPublico(id, eventId);
});

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id, eventId } = await params;
  const resultado = await leerEventoPublicoDelRequest(id, eventId);
  if (resultado.estado !== "publico") {
    return {
      title: "Evento — Comunidades",
      robots: { index: false, follow: false },
    };
  }

  const { evento, organizadorNombre } = resultado;
  const horario = textoHorario(evento.inicia_at, evento.termina_at);
  const cancelado = estadoDelEvento(evento, new Date()).cancelado;
  const url = urlPublicaEvento(evento.community_id, evento.id);
  // Quien ve la tarjeta del enlace en un chat puede no abrirla: la cancelacion
  // se lee antes que la fecha y el lugar.
  const aviso = cancelado ? "Cancelado: " : "";
  const title = `${aviso}${evento.titulo} · ${evento.community_nombre}`;
  const detalles = [
    horario,
    evento.lugar_nombre,
    organizadorNombre ? `Organiza ${organizadorNombre}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const description = `${aviso}${detalles || `${evento.titulo} en ${evento.community_nombre}`}`;

  return {
    title,
    description,
    alternates: { canonical: url },
    robots: cancelado ? { index: false, follow: false } : undefined,
    openGraph: {
      title,
      description,
      url,
      type: "website",
      siteName: "VICINO",
    },
  };
}

/**
 * La pagina de un evento: el evento arriba y, debajo, los comentarios de su
 * hilo con la misma UI que el hilo de una publicacion. Sin hilo visible
 * (borrado, o el muro no lo ensena) no hay bloque de comentarios.
 *
 * Para visitantes sin sesion solo se abre cuando la comunidad esta viva y es
 * publica (`es_privada = false`): una privada redirige a /login y una
 * comunidad oculta/archivada o evento moderado devuelve 404.
 *
 * Con sesion, detalle_evento ya filtra: un evento que no existe, que quien
 * pregunta no ve o que la moderacion oculto da cero filas, y eso es un 404,
 * igual que un evento de otra comunidad pedido con esta ruta.
 */
export default async function EventoPage({ params }: Props) {
  const { id, eventId } = await params;
  if (!UUID_RE.test(id) || !UUID_RE.test(eventId)) notFound();

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    const resultado = await leerEventoPublicoDelRequest(id, eventId);
    if (resultado.estado === "privada") redirect(loginPara(rutaEvento(id, eventId)));
    if (resultado.estado === "no_encontrado") notFound();
    if (resultado.estado === "tope") return <DemasiadasVisitas />;
    if (resultado.estado === "error") {
      Sentry.captureException(resultado.error, { tags: { action: "leer_evento_publico", area: "comunidades" } });
      return <ComunidadNoDisponible error={resultado.error} />;
    }

    const destino = destinoAutenticadoSeguro(rutaEvento(resultado.evento.community_id, resultado.evento.id));
    const accesoInvitado = {
      registro: `/register?next=${encodeURIComponent(destino)}`,
      login: loginPara(destino),
    };
    return (
      <div className="mx-auto w-full max-w-lg pb-28">
        <EventoDetalle
          evento={resultado.evento}
          ahora={new Date()}
          organizadorNombre={resultado.organizadorNombre}
          accesoInvitado={accesoInvitado}
        />
      </div>
    );
  }

  const [eventoR, perfilR, organizadorR] = await Promise.all([
    supabase.rpc("detalle_evento", { p_event_id: eventId }),
    supabase.from("profiles").select("nombre, foto, es_vendedor, seller_type, nombre_negocio").eq("id", user.id).maybeSingle(),
    supabase.rpc("identidad_organizador", { p_community_id: id }),
  ]);

  if (eventoR.error) {
    Sentry.captureException(eventoR.error, { tags: { action: "detalle_evento" } });
    return <ComunidadNoDisponible error={eventoR.error} />;
  }
  const fila: DetalleEventoLeido | undefined = eventoR.data?.[0];
  // El uuid de la ruta puede venir en mayusculas; la base lo da en minusculas.
  if (!fila || fila.community_id.toLowerCase() !== id.toLowerCase()) notFound();

  const [conFoto, hilo] = await Promise.all([
    conFotosFirmadas(supabase, [fila]),
    leerHiloDeEvento(supabase, fila.community_id, fila.post_id),
  ]);
  const evento = conFoto[0] ?? { ...fila, foto_url: null };
  const organizadorNombre = !organizadorR.error ? (organizadorR.data?.[0]?.nombre?.trim() || null) : null;
  const detalle = <EventoDetalle evento={evento} ahora={new Date()} organizadorNombre={organizadorNombre} />;

  if (!hilo || hilo === "fallo") {
    return (
      <div className="mx-auto w-full max-w-lg pb-28">
        {detalle}
        {hilo && <FalloDePagina error="No pudimos cargar los comentarios." />}
      </div>
    );
  }

  return (
    <HiloConservado fallo={hilo.falloComentarios}>
      <HiloPublicacion
        post={hilo.post}
        comentarios={hilo.comentarios}
        cursor={hilo.cursor}
        recientes={hilo.recientes}
        falloComentarios={hilo.falloComentarios}
        currentUser={{ id: user.id, nombre: publicProfileName(perfilR.data, "Tú"), foto: perfilR.data?.foto ?? null }}
        // detalle_evento ya exige la comunidad viva: basta con ser miembro.
        puedoComentar={evento.soy_miembro === true}
        puedoModerar={evento.soy_mando === true}
        encabezado={
          <>
            {detalle}
            <h2 className="mt-6 px-4 font-heading text-[15px] font-bold text-[color:var(--fg)]">Comentarios</h2>
          </>
        }
      />
    </HiloConservado>
  );
}
