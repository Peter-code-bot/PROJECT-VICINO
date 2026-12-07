import { publicProfileName } from "@vicino/shared";
import { notFound, redirect } from "next/navigation";
import * as Sentry from "@sentry/nextjs";
import { createClient } from "@/lib/supabase/server";
import { loginPara } from "@/lib/auth/acceso-invitado";
import { HiloPublicacion } from "@/components/comunidades/hilo-publicacion";
import { ComunidadNoDisponible } from "@/components/comunidades/no-disponible";
import { EventoDetalle } from "@/components/comunidades/eventos/evento-detalle";
import { traducirErrorComunidad } from "@/lib/comunidades/errores";
import { conFotosFirmadas, leerHiloDeEvento } from "@/lib/comunidades/eventos/leer-eventos";
import { rutaEvento, type DetalleEventoLeido } from "@/lib/comunidades/eventos/vista-evento";

interface Props {
  params: Promise<{ id: string; eventId: string }>;
}

export const dynamic = "force-dynamic";
export const metadata = { title: "Evento — Comunidades VICINO" };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * La pagina de un evento: el evento arriba y, debajo, los comentarios de su
 * hilo con la misma UI que el hilo de una publicacion. Sin hilo visible
 * (borrado, o el muro no lo ensena) no hay bloque de comentarios.
 *
 * detalle_evento ya filtra: un evento que no existe, que quien pregunta no ve
 * o que la moderacion oculto da cero filas, y eso es un 404, igual que un
 * evento de otra comunidad pedido con esta ruta.
 */
export default async function EventoPage({ params }: Props) {
  const { id, eventId } = await params;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(loginPara(rutaEvento(id, eventId)));

  if (!UUID_RE.test(id) || !UUID_RE.test(eventId)) notFound();

  const [eventoR, perfilR] = await Promise.all([
    supabase.rpc("detalle_evento", { p_event_id: eventId }),
    supabase.from("profiles").select("nombre, foto, es_vendedor, seller_type, nombre_negocio").eq("id", user.id).maybeSingle(),
  ]);

  if (eventoR.error) {
    Sentry.captureException(eventoR.error, { tags: { action: "detalle_evento" } });
    return <ComunidadNoDisponible titulo={traducirErrorComunidad(eventoR.error)} />;
  }
  const fila: DetalleEventoLeido | undefined = eventoR.data?.[0];
  // El uuid de la ruta puede venir en mayusculas; la base lo da en minusculas.
  if (!fila || fila.community_id.toLowerCase() !== id.toLowerCase()) notFound();

  const [conFoto, hilo] = await Promise.all([
    conFotosFirmadas(supabase, [fila]),
    leerHiloDeEvento(supabase, fila.community_id, fila.post_id),
  ]);
  const evento = conFoto[0] ?? { ...fila, foto_url: null };
  const detalle = <EventoDetalle evento={evento} ahora={new Date()} />;

  if (!hilo) {
    return <div className="mx-auto w-full max-w-lg pb-28">{detalle}</div>;
  }

  return (
    <HiloPublicacion
      post={hilo.post}
      comentarios={hilo.comentarios}
      cursor={hilo.cursor}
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
  );
}
