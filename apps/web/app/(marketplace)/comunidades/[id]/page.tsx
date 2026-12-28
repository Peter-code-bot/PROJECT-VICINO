import { publicProfileName } from "@vicino/shared";
import { redirect } from "next/navigation";
import * as Sentry from "@sentry/nextjs";
import type { PostgrestError } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { conAutoresVerificados } from "@/lib/comunidades/autores-verificados";
import { withCommunityPhotos } from "@/lib/comunidades/group-photo";
import { DetalleCabecera } from "@/components/comunidades/detalle-cabecera";
// import type: el modulo del drawer es "use client" y de ahi solo puede
// cruzar la frontera un tipo, que se borra al compilar. Traer una funcion de
// ahi revienta en runtime con el build en verde.
import type { SolicitudesIniciales } from "@/components/comunidades/comunidad-miembros-drawer";
import { MuroComunidad } from "@/components/comunidades/muro-comunidad";
import { MuroDifuminado } from "@/components/comunidades/muro-difuminado";
import { ComunidadNoDisponible } from "@/components/comunidades/no-disponible";
import { ProximoEvento } from "@/components/comunidades/proximo-evento";
import { EnlaceComercios } from "@/components/comunidades/directorio/enlace-comercios";
import { esMando, cursorDeUltimo, type IdentidadOrganizador, type PublicacionFijada } from "@/lib/comunidades/tipos";
import { traducirErrorComunidad, esErrorDePermiso, esErrorNoDisponible } from "@/lib/comunidades/errores";
import { conFotosFirmadas } from "@/lib/comunidades/eventos/leer-eventos";
import { sePuedePasar } from "@/lib/comunidades/pasar-disponible";
import { primerEventoSinCancelar, type EventoConFoto, type EventoLeido } from "@/lib/comunidades/eventos/vista-evento";
import { Archive } from "lucide-react";

interface Props {
  params: Promise<{ id: string }>;
}

export const dynamic = "force-dynamic";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGINA = 30;
const PAGINA_SOLICITUDES = 30;
/**
 * Proximos que se leen para hallar el primero sin cancelar: eventos_de_comunidad
 * trae los cancelados en su lugar. Si los diez lo estan, no hay tarjeta.
 */
const PROXIMOS_A_REVISAR = 10;

/** Muro sin pedir: la forma exacta que devuelve cargarMuroInicial, sin cast. */
const MURO_VACIO: Awaited<ReturnType<typeof cargarMuroInicial>> = { items: [], errorPermiso: false, error: null };

/** Lo que pinta el muro cuando un extra no se pidio o fallo: el bloque no sale. */
const SIN_FIJADAS: PublicacionFijada[] = [];
const SIN_EVENTOS: EventoConFoto[] = [];

type ClienteServidor = Awaited<ReturnType<typeof createClient>>;

/** Una lectura extra del muro: el dato, o el error de la base tal cual. */
type Lectura<T> = { data: T } | { error: PostgrestError };

export async function generateMetadata({ params }: Props) {
  const { id } = await params;
  if (!UUID_RE.test(id)) return { title: "Comunidad" };
  const supabase = await createClient();
  // Sin sesion la pagina manda a entrar: no hay titulo que pedir.
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) return { title: "Comunidad" };
  const { data } = await supabase.rpc("detalle_comunidad", { p_community_id: id });
  const nombre = data?.[0]?.nombre;
  return { title: nombre ? `${nombre} — Comunidades` : "Comunidad" };
}

export default async function ComunidadPage({ params }: Props) {
  const { id } = await params;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(`/comunidades/${id}`)}`);

  // Un id que no es uuid no toca la base: mismo estado que "no existe".
  if (!UUID_RE.test(id)) return <ComunidadNoDisponible />;

  const [detalleR, perfilR] = await Promise.all([
    supabase.rpc("detalle_comunidad", { p_community_id: id }),
    supabase.from("profiles").select("nombre, foto, es_vendedor, seller_type, nombre_negocio").eq("id", user.id).maybeSingle(),
  ]);

  if (detalleR.error) {
    Sentry.captureException(detalleR.error, { tags: { action: "detalle_comunidad" } });
    return <ComunidadNoDisponible titulo={traducirErrorComunidad(detalleR.error)} />;
  }
  const detalle = (await withCommunityPhotos(supabase, detalleR.data ?? []))[0];
  if (!detalle) return <ComunidadNoDisponible />;

  const currentUser = {
    id: user.id,
    nombre: publicProfileName(perfilR.data, "Tú"),
    foto: perfilR.data?.foto ?? null,
  };

  // El muro se pide solo cuando hay derecho a verlo: la comunidad esta viva
  // Y (soy miembro, o es publica). Una archivada u oculta NO se lee, ni
  // siquiera por sus miembros: feed_muro_comunidad, puedo_ver_publicacion y
  // comentarios_de_publicacion exigen archived_at IS NULL e is_hidden = false
  // desde 20260912200000 ("dejan de leerse"). Pedirlo igual daba P0002 y una
  // excepcion en Sentry por cada visita. Si aun asi la RPC dice 42501 (la
  // comunidad se cerro entre una lectura y otra), se pinta la silueta igual
  // que si fuera privada de entrada.
  const puedeVerMuro = detalle.disponible && (detalle.soy_miembro || !detalle.es_privada);
  // Los eventos siguen la regla de comunidad_ve_eventos (D3): la comunidad esta
  // viva y quien mira es miembro activo (soy_miembro es la membresia sin
  // left_at), o es publica. El bloqueo con el dueno ya lo filtro
  // detalle_comunidad: con bloqueo no hay fila. Hoy da lo mismo que
  // puedeVerMuro, pero es otra regla y lleva su nombre.
  const puedeVerEventos = detalle.disponible && (detalle.soy_miembro || !detalle.es_privada);
  // La cola se lee aqui para que el drawer de la cabecera abra con las
  // solicitudes puestas. Solo si hay mando: solicitudes_de_comunidad responde
  // 42501 a quien no manda. Y solo si es privada, igual que la pantalla de
  // administrar: en una publica se entra sin solicitar.
  const pedirSolicitudes = esMando(detalle.mi_rol) && detalle.es_privada && detalle.disponible;
  // Los extras del muro (proximo evento, fijadas y los eventos de las
  // publicaciones) van en el mismo Promise.all y nunca tumban la pagina: ver
  // extraDelMuro. Los eventos necesitan los ids del muro y de las fijadas, asi
  // que salen en cuanto esas dos lecturas llegan, sin esperar a las demas.
  const muroP = puedeVerMuro ? cargarMuroInicial(supabase, id) : Promise.resolve(MURO_VACIO);
  const fijadasP = puedeVerMuro
    ? extraDelMuro("publicaciones_fijadas_de_comunidad", SIN_FIJADAS, () => leerFijadas(supabase, id))
    : Promise.resolve(SIN_FIJADAS);
  const [posts, solicitudes, proximoEvento, fijadas, eventos, organizador, puedoPasarla] = await Promise.all([
    muroP,
    pedirSolicitudes ? cargarSolicitudesIniciales(supabase, id) : Promise.resolve(null),
    puedeVerEventos
      ? extraDelMuro<EventoConFoto | null>("eventos_de_comunidad@muro", null, () => leerProximoEvento(supabase, id))
      : Promise.resolve(null),
    fijadasP,
    puedeVerMuro
      ? extraDelMuro("eventos_de_publicaciones@muro", SIN_EVENTOS, async () => {
          const [muro, fijadasLeidas] = await Promise.all([muroP, fijadasP]);
          // Sin muro no hay donde pintar las tarjetas: no se pide nada.
          if (muro.error || muro.errorPermiso) return { data: SIN_EVENTOS };
          return leerEventosDePublicaciones(supabase, [...muro.items, ...fijadasLeidas].map((p) => p.id));
        })
      : Promise.resolve(SIN_EVENTOS),
    // La insignia es un extra: si la lectura falla, la cabecera sale sin ella.
    extraDelMuro<IdentidadOrganizador | null>("identidad_organizador@detalle", null, () =>
      leerOrganizador(supabase, id),
    ),
    detalle.mi_rol === "owner" && detalle.disponible
      ? extraDelMuro("pasar_mando_comunidad@detalle", false, async () => ({ data: await sePuedePasar(supabase) }))
      : Promise.resolve(false),
  ]);

  const muroBloqueado = (!puedeVerMuro || posts.errorPermiso) && !detalle.soy_miembro;
  // El enlace a "Eventos" va siempre para quien ve los eventos, haya o no un
  // proximo, y aunque la lectura del muro haya fallado. Solo se calla cuando
  // el muro dijo 42501 a quien no es miembro: la comunidad se cerro entre una
  // lectura y otra, y sus eventos tampoco se ven ya.
  const mostrarEventos = puedeVerEventos && !muroBloqueado;

  return (
    <div className="mx-auto w-full max-w-lg pb-28">
      <DetalleCabecera
        detalle={detalle}
        solicitudes={solicitudes}
        organizador={organizador}
        puedoPasarla={puedoPasarla}
      />

      {!detalle.disponible && detalle.soy_miembro && (
        <div className="mx-4 mb-3 flex items-start gap-2 rounded-2xl bg-[color:var(--card-2)] p-3 text-xs text-[color:var(--fg-muted)] shadow-[inset_0_0_0_1px_var(--border)]">
          <Archive className="mt-0.5 h-4 w-4 shrink-0" />
          {detalle.archivada
            ? "Esta comunidad fue eliminada. Ya no se puede leer ni publicar en ella; puedes salir cuando quieras."
            : "Esta comunidad no está disponible por ahora. Ya no se puede leer ni publicar en ella; puedes salir cuando quieras."}
        </div>
      )}

      {mostrarEventos && <ProximoEvento evento={proximoEvento} communityId={detalle.id} />}
      {/* El directorio de comercios es solo de miembros: la fila no lee nada, la lectura vive en /comercios. */}
      {detalle.soy_miembro && detalle.disponible && <EnlaceComercios communityId={detalle.id} />}

      <section className="px-4" aria-label="Muro">
        {!detalle.disponible ? null : muroBloqueado ? (
          <MuroDifuminado />
        ) : posts.error ? (
          <p className="py-10 text-center text-sm text-[color:var(--fg-muted)]">{posts.error}</p>
        ) : (
          <MuroComunidad
            communityId={detalle.id}
            communityNombre={detalle.nombre}
            esPrivada={detalle.es_privada}
            initialPosts={posts.items}
            initialCursor={cursorDeUltimo(posts.items, PAGINA)}
            currentUser={currentUser}
            puedoPublicar={detalle.soy_miembro && detalle.disponible}
            // Reaccionar exige pertenencia (alternar_like_publicacion, 42501):
            // un no miembro de una publica ve el muro pero no enciende corazones.
            puedoReaccionar={detalle.soy_miembro && detalle.disponible}
            puedoModerar={esMando(detalle.mi_rol)}
            // Fijar es del mando (fijar_publicacion_comunidad responde 42501 a los demas).
            puedoFijar={esMando(detalle.mi_rol) && detalle.disponible}
            initialFijadas={fijadas}
            initialEventos={eventos}
          />
        )}
      </section>
    </div>
  );
}

/**
 * Los extras del muro nunca tumban la pagina: si una lectura falla -- por
 * ejemplo PGRST202 porque el codigo llego a produccion antes que la
 * migracion -- ese bloque no se pinta y el muro sigue. A Sentry va como ya lo
 * hace la pagina: todo menos el 42501 y el P0002, que dicen que la comunidad
 * se cerro o se archivo entre una lectura y otra. El catch cubre ademas lo que
 * lance la firma de las fotos.
 */
async function extraDelMuro<T>(accion: string, vacio: T, leer: () => Promise<Lectura<T>>): Promise<T> {
  try {
    const r = await leer();
    if ("data" in r) return r.data;
    if (!esErrorDePermiso(r.error) && !esErrorNoDisponible(r.error)) {
      Sentry.captureException(r.error, { tags: { action: accion } });
    }
    return vacio;
  } catch (error) {
    Sentry.captureException(error, { tags: { action: accion } });
    return vacio;
  }
}

/**
 * El evento de "Proximo evento": el primero que sigue y no esta cancelado, con
 * su foto firmada (solo la suya). null si no queda ninguno entre los leidos o
 * si quien mira no ve los eventos (cero filas): no hay tarjeta, y el enlace a
 * "Eventos" sigue.
 */
async function leerProximoEvento(supabase: ClienteServidor, id: string): Promise<Lectura<EventoConFoto | null>> {
  const { data, error } = await supabase.rpc("eventos_de_comunidad", {
    p_community_id: id,
    p_pasados: false,
    p_limite: PROXIMOS_A_REVISAR,
  });
  if (error) return { error };
  const filas: EventoLeido[] = data ?? [];
  const siguiente = primerEventoSinCancelar(filas);
  if (!siguiente) return { data: null };
  const [evento] = await conFotosFirmadas(supabase, [siguiente]);
  return { data: evento ?? null };
}

/** El organizador verificado, o null si no hay fila (sin verificar, o el dueno ya no es el organizador). */
async function leerOrganizador(supabase: ClienteServidor, id: string): Promise<Lectura<IdentidadOrganizador | null>> {
  const { data, error } = await supabase.rpc("identidad_organizador", { p_community_id: id });
  if (error) return { error };
  return { data: data?.[0] ?? null };
}

/** Las fijadas que quien mira puede ver (a lo mas 3, la mas reciente primero). */
async function leerFijadas(supabase: ClienteServidor, id: string): Promise<Lectura<PublicacionFijada[]>> {
  const { data, error } = await supabase.rpc("publicaciones_fijadas_de_comunidad", { p_community_id: id });
  if (error) return { error };
  return { data: await conAutoresVerificados(supabase, data ?? []) };
}

/**
 * Los eventos de lo que se pinta de entrada: la primera pagina del muro y las
 * fijadas, porque una fijada puede ser de un evento mas viejo que esa pagina.
 * Son a lo mas 30 + 3 ids; la base mira los primeros 50.
 */
async function leerEventosDePublicaciones(
  supabase: ClienteServidor,
  postIds: string[],
): Promise<Lectura<EventoConFoto[]>> {
  const ids = [...new Set(postIds)];
  if (ids.length === 0) return { data: SIN_EVENTOS };
  const { data, error } = await supabase.rpc("eventos_de_publicaciones", { p_post_ids: ids });
  if (error) return { error };
  const filas: EventoLeido[] = data ?? [];
  return { data: await conFotosFirmadas(supabase, filas) };
}

async function cargarSolicitudesIniciales(
  supabase: Awaited<ReturnType<typeof createClient>>,
  id: string,
): Promise<SolicitudesIniciales> {
  const { data, error } = await supabase.rpc("solicitudes_de_comunidad", {
    p_community_id: id,
    result_limit: PAGINA_SOLICITUDES,
  });
  if (error) {
    // 42501 es un estado esperado: el mando se puede haber perdido entre
    // detalle_comunidad y esta lectura. El drawer pinta el motivo y la pagina
    // sigue en pie; a Sentry solo va lo que no se espera.
    if (!esErrorDePermiso(error)) {
      Sentry.captureException(error, { tags: { action: "solicitudes_de_comunidad@detalle" } });
    }
    return { items: [], cursor: null, error: traducirErrorComunidad(error) };
  }
  const items = data ?? [];
  const ultima = items[items.length - 1];
  return {
    items,
    // Solo si la pagina vino llena: un cursor con la pagina a medias haria
    // que el boton de cargar mas repitiera lo que ya esta en pantalla.
    cursor:
      items.length === PAGINA_SOLICITUDES && ultima ? { time: ultima.created_at, id: ultima.id } : null,
  };
}

async function cargarMuroInicial(supabase: Awaited<ReturnType<typeof createClient>>, id: string) {
  const { data, error } = await supabase.rpc("feed_muro_comunidad", {
    p_community_id: id,
    result_limit: PAGINA,
  });
  if (error) {
    if (esErrorDePermiso(error)) return { items: [], errorPermiso: true, error: null };
    // P0002: la comunidad se archivo u oculto entre detalle_comunidad y esta
    // llamada. Es un estado esperado, no un incidente para Sentry.
    if (esErrorNoDisponible(error)) return { items: [], errorPermiso: false, error: traducirErrorComunidad(error) };
    Sentry.captureException(error, { tags: { action: "feed_muro_comunidad" } });
    return { items: [], errorPermiso: false, error: traducirErrorComunidad(error) };
  }
  return { items: await conAutoresVerificados(supabase, data ?? []), errorPermiso: false, error: null };
}
