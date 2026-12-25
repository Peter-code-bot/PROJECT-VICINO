import { redirect } from "next/navigation";
import * as Sentry from "@sentry/nextjs";
import { createClient } from "@/lib/supabase/server";
import { withCommunityPhotos } from "@/lib/comunidades/group-photo";
import { AdminPanel } from "@/components/comunidades/admin/admin-panel";
import { ComunidadNoDisponible } from "@/components/comunidades/no-disponible";
import { esMando } from "@/lib/comunidades/tipos";
import { traducirErrorComunidad } from "@/lib/comunidades/errores";
import { leerEventosConFoto } from "@/lib/comunidades/eventos/leer-eventos";
import { leerPaginaPadron } from "@/lib/comunidades/leer-padron";
import { sePuedePasar } from "@/lib/comunidades/pasar-disponible";

interface Props {
  params: Promise<{ id: string }>;
}

export const dynamic = "force-dynamic";
export const metadata = { title: "Administrar comunidad" };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGINA_SOLICITUDES = 30;

export default async function AdministrarPage({ params }: Props) {
  const { id } = await params;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(`/comunidades/${id}/administrar`)}`);
  if (!UUID_RE.test(id)) return <ComunidadNoDisponible />;

  const { data: detalleData, error: detalleError } = await supabase.rpc("detalle_comunidad", {
    p_community_id: id,
  });
  if (detalleError) {
    Sentry.captureException(detalleError, { tags: { action: "detalle_comunidad@administrar" } });
    return <ComunidadNoDisponible titulo={traducirErrorComunidad(detalleError)} />;
  }
  const detalle = (await withCommunityPhotos(supabase, detalleData ?? []))[0];
  if (!detalle) return <ComunidadNoDisponible />;
  // Sin mando aqui no hay nada que ver: de vuelta a la comunidad.
  if (!esMando(detalle.mi_rol) || !detalle.disponible) redirect(`/comunidades/${id}`);

  const esOwner = detalle.mi_rol === "owner";

  // Siete lecturas independientes. Las del owner se piden solo si lo es:
  // centro_de_mi_comunidad devuelve cero filas a un moderador. El padron, los
  // enlaces de invitacion y los eventos los ve todo el mando. allSettled: que falle una no tira la pagina.
  const [centroR, solicitudesR, miembrosR, topeR, invitacionesR, eventosR, pasarR] = await Promise.allSettled([
    esOwner ? supabase.rpc("centro_de_mi_comunidad", { p_community_id: id }) : Promise.resolve(null),
    detalle.es_privada
      ? supabase.rpc("solicitudes_de_comunidad", { p_community_id: id, result_limit: PAGINA_SOLICITUDES })
      : Promise.resolve(null),
    // Todo el mando lee el padron (la policy deja a quien modera): 50 por pagina.
    leerPaginaPadron(supabase, id, null),
    esOwner ? supabase.rpc("comunidades_limite", { p_clave: "moderadores_por_comunidad" }) : Promise.resolve(null),
    supabase.rpc("invitaciones_de_comunidad", { p_community_id: id }),
    // Los proximos, cancelados incluidos, con la foto ya firmada.
    leerEventosConFoto(supabase, id, false),
    esOwner ? sePuedePasar(supabase) : Promise.resolve(false),
  ]);

  const valor = <T,>(r: PromiseSettledResult<T>): T | null => (r.status === "fulfilled" ? r.value : null);
  const centroData = valor(centroR);
  const solicitudesData = valor(solicitudesR);
  const miembrosPagina = valor(miembrosR);
  const topeData = valor(topeR);
  const invitacionesData = valor(invitacionesR);

  for (const [nombre, r] of [
    ["invitaciones_de_comunidad", invitacionesData],
    ["centro_de_mi_comunidad", centroData],
    ["solicitudes_de_comunidad", solicitudesData],
    ["comunidades_limite", topeData],
  ] as const) {
    if (r?.error) Sentry.captureException(r.error, { tags: { action: nombre } });
  }

  // leerEventosConFoto devuelve { data } o { error }, no la respuesta cruda.
  const eventosData = valor(eventosR);
  const errorEventos = eventosData && "error" in eventosData ? eventosData.error : null;
  if (eventosR.status === "rejected") {
    Sentry.captureException(eventosR.reason, { tags: { action: "eventos_de_comunidad@administrar" } });
  } else if (errorEventos) {
    Sentry.captureException(errorEventos, { tags: { action: "eventos_de_comunidad@administrar" } });
  }

  const solicitudes = solicitudesData?.data ?? [];
  const ultimaSolicitud = solicitudes[solicitudes.length - 1];
  const errorPadron = miembrosPagina && "error" in miembrosPagina ? miembrosPagina.error : null;
  if (miembrosR.status === "rejected") {
    Sentry.captureException(miembrosR.reason, { tags: { action: "community_members@administrar" } });
  } else if (errorPadron) {
    Sentry.captureException(errorPadron, { tags: { action: "community_members@administrar" } });
  }

  return (
    <AdminPanel
      // El panel se queda con lo que trajo al abrirse: si luego cambia mi rol (me la pasan, o la paso), empieza de nuevo.
      key={detalle.mi_rol}
      detalle={detalle}
      centro={centroData?.data?.[0] ?? null}
      solicitudes={{
        items: solicitudes,
        cursor:
          solicitudes.length === PAGINA_SOLICITUDES && ultimaSolicitud
            ? { time: ultimaSolicitud.created_at, id: ultimaSolicitud.id }
            : null,
        error: solicitudesData?.error ? traducirErrorComunidad(solicitudesData.error) : undefined,
      }}
      miUserId={user.id}
      miembros={{
        items: miembrosPagina && "data" in miembrosPagina ? miembrosPagina.data.items : [],
        cursor: miembrosPagina && "data" in miembrosPagina ? miembrosPagina.data.cursor : null,
        error:
          miembrosR.status === "rejected"
            ? "No se pudo leer la lista de miembros ahora mismo."
            : errorPadron
              ? traducirErrorComunidad(errorPadron)
              : undefined,
      }}
      // Si la RPC de limites falla no se inventa un numero: sin tope conocido
      // el panel no deshabilita nada y la base responde 23514 al sexto.
      invitaciones={{
        items: invitacionesData?.data ?? [],
        error: invitacionesR.status === "rejected"
          ? "No se pudieron leer los enlaces ahora mismo."
          : invitacionesData?.error
            ? traducirErrorComunidad(invitacionesData.error)
            : undefined,
      }}
      eventos={{
        items: eventosData && "data" in eventosData ? eventosData.data : [],
        error: eventosR.status === "rejected"
          ? "No se pudieron leer los eventos ahora mismo."
          : errorEventos
            ? traducirErrorComunidad(errorEventos)
            : undefined,
      }}
      topeModeradores={typeof topeData?.data === "number" ? topeData.data : Number.POSITIVE_INFINITY}
      puedePasarla={valor(pasarR) ?? false}
    />
  );
}
