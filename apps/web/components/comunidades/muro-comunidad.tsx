"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Loader2, MessageSquare } from "lucide-react";
import { reportarError } from "@/lib/observability/reportar";
import { BotonActualizar } from "@/components/shared/boton-actualizar";
import { useInfiniteCursor } from "@/hooks/use-infinite-cursor";
import { pideActualizar } from "@/lib/avisar-error";
import { esFalloDeRed } from "@/lib/net/fallo-de-red";
import { enSegundoPlano } from "@/lib/net/segundo-plano";
import { avisarCambioDelMuro } from "@/lib/comunidades/muro-al-dia";
import { publicarEnComunidad } from "@/app/(marketplace)/comunidades/actions";
import type { PostComunidad, CursorComunidad, PublicacionFijada } from "@/lib/comunidades/tipos";
import type { EventoConFoto } from "@/lib/comunidades/eventos/vista-evento";
import { Fijadas } from "./fijadas";
import { PostCard } from "./post-card";
import { PostComposer, type EnvioDeMuro } from "./post-composer";
import { useVolverAlMuro } from "./use-volver-al-muro";

const cargarMuro = enSegundoPlano("cargarMuro");
const cargarMuroUnificado = enSegundoPlano("cargarMuroUnificado");
const cargarEventosDePublicaciones = enSegundoPlano("cargarEventosDePublicaciones");

const PAGINA = 30;

const TAGS_EVENTOS = { action: "eventos_de_publicaciones@muro", area: "comunidades" } as const;

/** Sin eventos: identidad estable. */
const SIN_EVENTOS: ReadonlyMap<string, EventoConFoto> = new Map<string, EventoConFoto>();

/**
 * Suma eventos al mapa, por la publicacion de su hilo. Devuelve un mapa nuevo,
 * o el mismo si no hay nada que sumar: un evento sin hilo no tiene donde
 * pintarse.
 */
function conEventos(
  previos: ReadonlyMap<string, EventoConFoto>,
  nuevos: readonly EventoConFoto[],
): ReadonlyMap<string, EventoConFoto> {
  if (!nuevos.some((e) => e.post_id)) return previos;
  const siguiente = new Map(previos);
  for (const evento of nuevos) {
    if (evento.post_id) siguiente.set(evento.post_id, evento);
  }
  return siguiente;
}

interface MuroComunidadProps {
  /** null = muro unificado de mis comunidades (feed_comunidades_explorar). */
  communityId: string | null;
  communityNombre?: string;
  esPrivada?: boolean;
  initialPosts: PostComunidad[];
  initialCursor: CursorComunidad | null;
  currentUser: { id: string; nombre: string; foto: string | null } | null;
  /** Solo miembros publican; el mando local ademas borra lo ajeno. */
  puedoPublicar: boolean;
  /**
   * Solo miembros reaccionan (la base rechaza con 42501 a quien no pertenece).
   * En el muro unificado siempre se es miembro; en /comunidades/[id] de una
   * publica, un no miembro ve el muro pero no enciende corazones.
   */
  puedoReaccionar?: boolean;
  puedoModerar?: boolean;
  vacio?: { titulo: string; texto: string };
  /**
   * Eventos de la primera pagina y de las fijadas (eventos_de_publicaciones):
   * la publicacion de un evento pinta su tarjeta. Las paginas siguientes los
   * piden solas, y el muro unificado, que no los trae, tambien los de la primera.
   */
  initialEventos?: EventoConFoto[];
  /** Fijadas (publicaciones_fijadas_de_comunidad): van arriba del muro. Solo el muro de una comunidad. */
  initialFijadas?: PublicacionFijada[];
  /** El mando: "Fijar" y "Quitar de fijadas" en el menu de cada publicacion. */
  puedoFijar?: boolean;
  onGuardada?: (postId: string, guardada: boolean) => void;
  onBorrada?: (postId: string) => void;
}

/**
 * Muro paginado por cursor (created_at, id) con carga al llegar abajo. Arriba
 * van las fijadas y el composer, como en cualquier muro; publicar la pone
 * primero sin tocar el cursor (la nueva publicacion es mas reciente que
 * todo lo cargado).
 */
export function MuroComunidad({
  communityId,
  communityNombre,
  esPrivada = false,
  initialPosts,
  initialCursor,
  currentUser,
  puedoPublicar,
  puedoReaccionar = true,
  puedoModerar = false,
  vacio,
  initialEventos,
  initialFijadas,
  puedoFijar = false,
  onGuardada,
  onBorrada,
}: MuroComunidadProps) {
  const deComunidad = communityId !== null;
  // Eventos y fijadas se leen de los props SOLO al montar, como las
  // publicaciones en useInfiniteCursor: despues mandan las paginas nuevas,
  // fijar, quitar y borrar.
  const [eventos, setEventos] = useState<ReadonlyMap<string, EventoConFoto>>(() =>
    deComunidad ? conEventos(SIN_EVENTOS, initialEventos ?? []) : SIN_EVENTOS,
  );
  const [fijadas, setFijadas] = useState<PublicacionFijada[]>(() => (deComunidad ? (initialFijadas ?? []) : []));
  const idsFijadas = useMemo(() => new Set(fijadas.map((f) => f.id)), [fijadas]);
  const puedoFijarAqui = deComunidad && puedoFijar;

  /**
   * Los eventos de una pagina nueva. Si la lectura falla, esas publicaciones
   * se ven como cualquier otra (con su titulo): la tarjeta es un extra y no
   * puede volver error una pagina del muro que si llego. Un `{ error }` ya lo
   * reporto la accion si era inesperado; lo que se lanza va a Sentry desde
   * aqui, menos un corte de la red, que no es un fallo de la app.
   */
  async function sumarEventos(postIds: string[]): Promise<void> {
    try {
      const r = await cargarEventosDePublicaciones(postIds);
      if ("data" in r) setEventos((prev) => conEventos(prev, r.data));
    } catch (fallo) {
      if (!esFalloDeRed(fallo)) reportarError(fallo, { tags: TAGS_EVENTOS });
    }
  }

  const {
    items: posts,
    isLoading,
    hasMore,
    error,
    loadMore,
    removeItem,
    setItems,
  } = useInfiniteCursor<PostComunidad, CursorComunidad>({
    action: async ({ cursor, limit }) => {
      const pagina = communityId
        ? await cargarMuro({ community_id: communityId, cursor, limit })
        : await cargarMuroUnificado({ cursor, limit });
      // Las tarjetas llegan con su pagina: sin esperar, la publicacion de un
      // evento se pintaria como texto y saltaria a tarjeta un momento despues.
      if (!pagina.error && pagina.items.length > 0) await sumarEventos(pagina.items.map((p) => p.id));
      return pagina;
    },
    initialItems: initialPosts,
    initialCursor,
    limit: PAGINA,
  });

  // El muro unificado vive en el inicio, que ya recuerda donde se quedo.
  useVolverAlMuro(deComunidad, posts.length, hasMore);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- se guardan al llegar la respuesta, no al correr el efecto
    if (!deComunidad && initialPosts.length > 0) void sumarEventos(initialPosts.map((p) => p.id));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- solo los de la primera pagina: los demas llegan con la suya
  }, [deComunidad]);

  const sentinelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = sentinelRef.current;
    // Si fallo, el final sigue a la vista y se volveria a pedir sin parar: ahi esta «Reintentar».
    if (!el || !hasMore || error) return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) void loadMore();
      },
      { rootMargin: "400px 0px" },
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [error, hasMore, loadMore]);

  /**
   * Un like (o un conteo nuevo) en una copia se refleja en la otra: la del
   * muro y la fijada. Si la publicacion no esta fijada, las fijadas se
   * devuelven tal cual y React no vuelve a pintar por ellas (el muro
   * unificado nunca tiene fijadas).
   */
  function alCambiar(postId: string, cambios: Partial<PostComunidad>) {
    setItems((prev) => prev.map((p) => (p.id === postId ? { ...p, ...cambios } : p)));
    setFijadas((prev) =>
      prev.some((f) => f.id === postId)
        ? prev.map((f) => (f.id === postId ? { ...f, ...cambios, fijada_at: f.fijada_at } : f))
        : prev,
    );
  }

  function alBorrar(postId: string) {
    removeItem((p) => p.id === postId);
    setFijadas((prev) => (prev.some((f) => f.id === postId) ? prev.filter((f) => f.id !== postId) : prev));
    if (communityId) avisarCambioDelMuro({ communityId, cuantas: -1 });
    onBorrada?.(postId);
  }

  /**
   * Fijar o quitar, ya confirmado por la base: el bloque de arriba y la
   * etiqueta en el muro cambian sin recargar. La recien fijada va primero,
   * como la ordena publicaciones_fijadas_de_comunidad (fijada_at descendente),
   * y fijar de nuevo una fijada no la mueve.
   */
  function alFijar(post: PostComunidad, fijada: boolean) {
    setFijadas((prev) => {
      if (!fijada) return prev.filter((f) => f.id !== post.id);
      if (prev.some((f) => f.id === post.id)) return prev;
      return [{ ...post, fijada_at: new Date().toISOString() }, ...prev];
    });
  }

  async function publicar({ texto, imagenes, clave }: EnvioDeMuro): Promise<string | null> {
    if (!communityId || !currentUser) return "Inicia sesión para publicar.";
    const r = await publicarEnComunidad({ community_id: communityId, texto, imagenes, clave });
    if ("error" in r) return r.error;
    // La fila optimista se arma con lo que devuelve la RPC (id, created_at) y
    // lo que ya se sabe del autor. Al recargar llega la autoritativa. Al repetir
    // un envio que si se habia guardado, puede que ya este en el muro.
    const nueva: PostComunidad = {
      id: r.data.id,
      community_id: communityId,
      community_nombre: communityNombre ?? "",
      community_es_privada: esPrivada,
      author_id: currentUser.id,
      author_nombre: currentUser.nombre,
      author_foto: currentUser.foto ?? "",
      author_trust_level: "",
      cuerpo: texto,
      // La fila optimista ya ensena las imagenes: sin esto, la publicacion
      // aparece sin fotos hasta que el muro se recarga, y parece que no se
      // subieron.
      imagenes,
      created_at: r.data.created_at,
      likes_count: 0,
      comentarios_count: 0,
      le_di_like: false,
      guardada: false,
    };
    setItems((prev) => (prev.some((p) => p.id === nueva.id) ? prev : [nueva, ...prev]));
    if (!posts.some((p) => p.id === nueva.id)) avisarCambioDelMuro({ communityId, cuantas: 1, cuando: nueva.created_at });
    return null;
  }

  return (
    <div className="space-y-3">
      <Fijadas
        publicaciones={fijadas}
        eventos={eventos}
        currentUserId={currentUser?.id ?? null}
        puedoModerar={puedoModerar}
        puedoReaccionar={puedoReaccionar}
        puedoFijar={puedoFijarAqui}
        nombreComunidad={communityNombre}
        onFijada={alFijar}
        onBorrada={alBorrar}
        onCambio={alCambiar}
      />

      {puedoPublicar && communityId && currentUser && (
        <PostComposer
          accionInteraccion="publicar_post_comunidad"
          placeholder={`Comparte algo con ${communityNombre ?? "la comunidad"}`}
          communityId={communityId}
          autorId={currentUser.id}
          onEnviar={publicar}
          autor={{ nombre: currentUser.nombre, foto: currentUser.foto }}
        />
      )}

      {posts.length === 0 && !isLoading && (
        <div className="py-14 text-center">
          <div className="mx-auto mb-3 inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-[color:var(--sidebar-bg)]">
            <MessageSquare className="h-7 w-7 text-[color:var(--fg-muted)]" />
          </div>
          <p className="text-sm font-medium text-[color:var(--fg)]">{vacio?.titulo ?? "Todavía no hay publicaciones"}</p>
          <p className="mt-1 text-xs text-[color:var(--fg-muted)]">
            {vacio?.texto ?? (puedoPublicar ? "Sé quien rompa el hielo." : "Únete para ser quien rompa el hielo.")}
          </p>
        </div>
      )}

      {posts.map((post) => (
        <PostCard
          key={post.id}
          post={post}
          currentUserId={currentUser?.id ?? null}
          puedoModerar={puedoModerar}
          puedoReaccionar={puedoReaccionar}
          nombreComunidad={communityNombre}
          conComunidad={communityId === null}
          evento={eventos.get(post.id)}
          fijada={idsFijadas.has(post.id)}
          puedoFijar={puedoFijarAqui}
          onFijada={alFijar}
          onBorrada={alBorrar}
          onCambio={alCambiar}
          onGuardada={onGuardada}
        />
      ))}

      <div ref={sentinelRef} aria-hidden="true" className="h-px" />

      {isLoading && (
        <div className="flex justify-center py-4" role="status" aria-live="polite">
          <Loader2 className="h-5 w-5 animate-spin text-[color:var(--fg-muted)]" />
          <span className="sr-only">Cargando más publicaciones</span>
        </div>
      )}
      {error && (
        <div className="flex flex-col items-center gap-2 py-4 text-center">
          <p className="text-xs text-[color:var(--fg-muted)]">{error}</p>
          <BotonActualizar mensaje={error} />
          {!pideActualizar(error) && (
            <button
              type="button"
              onClick={() => void loadMore()}
              className="text-xs font-semibold text-brand-texto hover:underline"
            >
              Reintentar
            </button>
          )}
        </div>
      )}
      {!hasMore && posts.length > 0 && (
        <p className="py-6 text-center text-xs text-[color:var(--fg-dim)]">Estás al día</p>
      )}
    </div>
  );
}
