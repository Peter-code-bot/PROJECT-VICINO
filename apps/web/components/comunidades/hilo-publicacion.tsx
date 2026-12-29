"use client";

import { useEffect, useState, type ReactNode } from "react";
import { BotonRegresar } from "@/components/ui/boton-regresar";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useVolverOSalir } from "@/lib/navigation/volver-o-salir";
import { toast } from "sonner";
import { Flag, Loader2, Lock, Trash2 } from "lucide-react";
import { formatRelativeTime } from "@vicino/shared";
import { BotonActualizar } from "@/components/shared/boton-actualizar";
import { useInfiniteCursor } from "@/hooks/use-infinite-cursor";
import { pideActualizar } from "@/lib/avisar-error";
import { UserAvatar } from "@/components/ui/user-avatar";
import { ReportModal } from "@/components/moderation/report-modal";
import { cargarComentarios, comentarPublicacion, eliminarPublicacion } from "@/app/(marketplace)/comunidades/actions";
import { sinLanzar } from "@/lib/sin-lanzar";
import { cortarTexto } from "@/lib/cortar-texto";
import { MENSAJE_GENERICO } from "@/lib/comunidades/errores";
import type { PostComunidad, ComentarioComunidad, CursorComunidad } from "@/lib/comunidades/tipos";
import type { EventoConFoto } from "@/lib/comunidades/eventos/vista-evento";
import { PostCard, ImagenesPublicacion } from "./post-card";
import { PostComposer, type EnvioDeMuro } from "./post-composer";
import { leerImagenes } from "@/lib/comunidades/media";
import { ConfirmarDialog } from "./confirmar-dialog";
import { FalloDePagina } from "./fallo-de-pagina";
import { markCommunityNavigationReplace } from "@/lib/navigation/retorno-comunidad";

const PAGINA = 30;
// Estable entre renders: useInfiniteCursor la usa como dependencia de loadMore.
const claveComentario = (c: ComentarioComunidad) => c.id;
/** El aviso de un comentario lo lleva en su enlace (lib/notificaciones/destino.ts). */
const idDeComentario = (id: string) => `comentario-${id}`;
const RECIENTES = "comentarios-recientes";
const BOTON_DE_LISTA =
  "inline-flex h-11 items-center gap-2 rounded-full bg-[color:var(--card-2)] px-4 text-[13px] font-semibold text-[color:var(--fg)] shadow-[inset_0_0_0_1px_var(--border)] disabled:opacity-60";

interface HiloPublicacionProps {
  post: PostComunidad;
  comentarios: ComentarioComunidad[];
  cursor: CursorComunidad | null;
  /** Los ultimos de un hilo largo: van al final, despues de lo que falta por cargar. */
  recientes?: ComentarioComunidad[];
  /** No se pudieron leer: que no haya ninguno no quiere decir que nadie comento. */
  falloComentarios?: boolean;
  /** Si la publicacion es de un evento, su tarjeta en lugar del titulo. */
  evento?: EventoConFoto;
  currentUser: { id: string; nombre: string; foto: string | null };
  puedoComentar: boolean;
  puedoModerar: boolean;
  /**
   * Sustituye la cabecera (regreso + tarjeta de la publicacion). La pagina de
   * un evento pone ahi el evento y debajo quedan los comentarios de su hilo,
   * con el mismo composer, cargar mas, reportar y borrar.
   */
  encabezado?: ReactNode;
}

/**
 * Hilo de una publicacion: la publicacion arriba (misma tarjeta del muro,
 * sin recortar), los comentarios en orden ASCENDENTE con cursor `>` y el
 * composer abajo, pegado como en el chat (chat-window es el molde).
 *
 * Es una RUTA real y no un sheet: la notificacion "comentario en tu
 * publicacion" tiene que abrir el hilo directamente (decision 11), y un
 * sheet obligaria a cargar primero el muro entero y luego abrirse desde un
 * parametro. La ruta ademas se comparte, tiene loading.tsx propio y el
 * boton atras del sistema hace lo que se espera.
 */
export function HiloPublicacion({
  post,
  comentarios: iniciales,
  cursor,
  recientes,
  falloComentarios = false,
  evento,
  currentUser,
  puedoComentar,
  puedoModerar,
  encabezado,
}: HiloPublicacionProps) {
  const router = useRouter();
  const volver = useVolverOSalir();
  const [cabecera, setCabecera] = useState<PostComunidad>(post);
  const [aBorrar, setABorrar] = useState<ComentarioComunidad | null>(null);
  const [borrando, setBorrando] = useState(false);
  // Un comentario es una fila de community_posts: se reporta con el mismo
  // target_type que una publicacion (report-modal + /api/reports ya lo saben).
  const [aReportar, setAReportar] = useState<ComentarioComunidad | null>(null);

  const {
    items: comentarios,
    isLoading,
    hasMore,
    error,
    loadMore,
    removeItem,
  } = useInfiniteCursor<ComentarioComunidad, CursorComunidad>({
    action: ({ cursor: c, limit }) => cargarComentarios({ post_id: post.id, cursor: c, limit }),
    initialItems: iniciales,
    initialCursor: cursor,
    limit: PAGINA,
    getKey: claveComentario,
  });

  // Los ultimos y los que se escriben aqui. Mientras falten paginas van despues
  // del boton: pegados a la lista quedarian en medio, entre el 30 y el 31.
  const [alFinal, setAlFinal] = useState<ComentarioComunidad[]>(recientes ?? []);
  const yaEnLista = new Set(comentarios.map(claveComentario));
  const ultimos = alFinal.filter((c) => !yaEnLista.has(c.id));

  useEffect(() => {
    if (!window.location.hash.startsWith(`#${idDeComentario("")}`)) return;
    document.getElementById(window.location.hash.slice(1))?.scrollIntoView({ block: "center" });
  }, []);

  async function comentar({ texto, imagenes, clave }: EnvioDeMuro): Promise<string | null> {
    const r = await comentarPublicacion({ community_id: post.community_id, parent_post_id: post.id, texto, imagenes, clave });
    if ("error" in r) return r.error;
    const propio: ComentarioComunidad = {
      id: r.data.id,
      author_id: currentUser.id,
      author_nombre: currentUser.nombre,
      author_foto: currentUser.foto ?? "",
      cuerpo: texto,
      // Igual que en el muro: el comentario optimista ya ensena sus imagenes.
      imagenes,
      created_at: r.data.created_at,
      puedo_borrar: true,
    };
    // Al repetir un envio que si se habia guardado, «Cargar mas» pudo traerlo ya.
    setAlFinal((prev) => (prev.some((c) => c.id === propio.id) ? prev : [...prev, propio]));
    // Si ya venia con la pagina, la cuenta de la pagina ya lo trae.
    if (![...iniciales, ...(recientes ?? [])].some((c) => c.id === propio.id)) {
      setCabecera((prev) => ({ ...prev, comentarios_count: prev.comentarios_count + 1 }));
    }
    return null;
  }

  async function borrarComentario() {
    if (!aBorrar) return;
    setBorrando(true);
    const r = await sinLanzar(eliminarPublicacion(aBorrar.id), MENSAJE_GENERICO);
    setBorrando(false);
    if ("error" in r) {
      toast.error(r.error);
      return;
    }
    removeItem((c) => c.id === aBorrar.id);
    setAlFinal((prev) => prev.filter((c) => c.id !== aBorrar.id));
    setCabecera((prev) => ({ ...prev, comentarios_count: Math.max(0, prev.comentarios_count - 1) }));
    setABorrar(null);
    toast.success("Comentario borrado");
  }

  const filaDeComentario = (c: ComentarioComunidad) => (
    <li key={c.id} id={idDeComentario(c.id)} className="flex scroll-mt-24 gap-3">
      <Link href={`/vendedor/${c.author_id}`} aria-label={c.author_nombre} className="shrink-0 pt-0.5">
        <UserAvatar src={c.author_foto} name={c.author_nombre} size="sm" />
      </Link>
      <div className="min-w-0 flex-1 rounded-2xl rounded-tl-md bg-[color:var(--sidebar-bg)] px-3.5 py-2.5">
        <div className="flex items-baseline justify-between gap-2">
          <Link href={`/vendedor/${c.author_id}`} className="truncate text-[13px] font-semibold text-[color:var(--fg)]">
            {c.author_nombre}
          </Link>
          <time suppressHydrationWarning dateTime={c.created_at} className="shrink-0 text-[11px] text-[color:var(--fg-dim)]">
            {formatRelativeTime(c.created_at)}
          </time>
        </div>
        {c.cuerpo && (
          <p className="mt-0.5 whitespace-pre-wrap break-words text-[14px] leading-relaxed text-[color:var(--fg)]">{c.cuerpo}</p>
        )}
        <ImagenesPublicacion
          rutas={leerImagenes((c as { imagenes?: unknown }).imagenes)}
          autorNombre={c.author_nombre}
          className="mt-2"
        />
        <div className="mt-1 flex items-center gap-3">
          {c.author_id !== currentUser.id && (
            <button
              type="button"
              onClick={() => setAReportar(c)}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-[color:var(--fg-muted)] hover:text-[color:var(--fg)]"
            >
              <Flag className="h-3 w-3" />
              Reportar
            </button>
          )}
          {(c.puedo_borrar || puedoModerar) && (
            <button
              type="button"
              onClick={() => setABorrar(c)}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-[color:var(--fg-muted)] hover:text-red-600"
            >
              <Trash2 className="h-3 w-3" />
              Borrar
            </button>
          )}
        </div>
      </div>
    </li>
  );

  return (
    // El padding inferior reserva el hueco del composer fijo + la barra
    // inferior en movil; en escritorio solo el del composer.
    <div className="mx-auto flex w-full max-w-lg flex-col pb-[calc(env(safe-area-inset-bottom)+10rem)] menu-lateral:pb-24">
      {encabezado ?? (
        <>
          <div className="flex items-center gap-3 px-4 pt-3 pb-2">
            <BotonRegresar onClick={volver} aria-label="Volver" />
            <div className="min-w-0">
              <p className="text-[10.5px] font-bold uppercase tracking-[0.12em] text-brand-texto">Publicación</p>
              <Link href={`/comunidades/${post.community_id}`} className="flex items-center gap-1 font-heading text-[15px] font-bold text-[color:var(--fg)] hover:underline">
                {post.community_es_privada && <Lock className="h-3.5 w-3.5 shrink-0" />}
                <span className="truncate">{post.community_nombre}</span>
              </Link>
            </div>
          </div>

          <div className="px-4">
            <PostCard
              post={cabecera}
              currentUserId={currentUser.id}
              puedoModerar={puedoModerar}
              puedoReaccionar={puedoComentar}
              nombreComunidad={post.community_nombre}
              esCabeceraDeHilo
              evento={evento}
              onCambio={(_, cambios) => setCabecera((prev) => ({ ...prev, ...cambios }))}
              onBorrada={() => {
                const destination = `/comunidades/${post.community_id}`;
                markCommunityNavigationReplace(destination);
                router.replace(destination);
              }}
            />
          </div>
        </>
      )}

      <section className="mt-4 px-4" aria-label="Comentarios">
        {falloComentarios && comentarios.length === 0 && <FalloDePagina error="No pudimos cargar los comentarios." />}
        {!falloComentarios && comentarios.length + ultimos.length === 0 && !isLoading && (
          <p className="py-8 text-center text-sm text-[color:var(--fg-muted)]">
            {puedoComentar ? "Nadie ha comentado todavía. Sé la primera persona." : "Nadie ha comentado todavía."}
          </p>
        )}
        {hasMore && ultimos.length > 0 && (
          <div className="flex justify-center pb-4">
            <button
              type="button"
              onClick={() => document.getElementById(RECIENTES)?.scrollIntoView({ behavior: "smooth", block: "start" })}
              className={BOTON_DE_LISTA}
            >
              Ver los más recientes
            </button>
          </div>
        )}
        <ul className="space-y-3">
          {comentarios.map(filaDeComentario)}
        </ul>

        {hasMore && (
          <div className="flex justify-center py-4">
            <button
              type="button"
              onClick={() => void loadMore()}
              disabled={isLoading}
              className={BOTON_DE_LISTA}
            >
              {isLoading && <Loader2 className="h-4 w-4 animate-spin" />}
              Cargar más comentarios
            </button>
          </div>
        )}
        {error && (
          <p className="py-3 text-center text-xs text-[color:var(--fg-muted)]">
            {error}{" "}
            {!pideActualizar(error) && (
              <button type="button" onClick={() => void loadMore()} className="font-semibold text-brand-texto hover:underline">
                Reintentar
              </button>
            )}
          </p>
        )}
        {error && <BotonActualizar mensaje={error} />}
        {ultimos.length > 0 && (
          <div id={RECIENTES} className="scroll-mt-24 pt-3">
            {hasMore && <h3 className="pb-3 text-xs font-semibold text-[color:var(--fg-muted)]">Los más recientes</h3>}
            <ul className="space-y-3">{ultimos.map(filaDeComentario)}</ul>
          </div>
        )}
      </section>

      {puedoComentar ? (
        // En movil el composer va justo encima de la barra inferior (misma
        // altura que el FAB de solicitudes); en escritorio la barra no existe
        // y el sidebar ocupa 16 rem a la izquierda.
        <div data-sobre-la-barra className="fixed inset-x-0 bottom-[calc(env(safe-area-inset-bottom)+5.25rem)] z-30 px-4 py-2 menu-lateral:bottom-0 menu-lateral:left-64 menu-lateral:border-t menu-lateral:border-[color:var(--border)]/15 menu-lateral:bg-[color:var(--bg)]/95 menu-lateral:py-3 menu-lateral:backdrop-blur">
          <div className="mx-auto max-w-lg">
            <PostComposer
              placeholder="Escribe un comentario"
              communityId={post.community_id}
              autorId={currentUser.id}
              hiloId={post.id}
              onEnviar={comentar}
              compacto
              etiquetaBoton="Comentar"
              accionInteraccion="comentar_comunidad"
            />
          </div>
        </div>
      ) : (
        <p className="px-4 pt-6 text-center text-xs text-[color:var(--fg-muted)]">
          Únete a la comunidad para comentar.
        </p>
      )}

      {aReportar && (
        <ReportModal
          open
          onClose={() => setAReportar(null)}
          targetType="community_post"
          targetId={aReportar.id}
          targetLabel={cortarTexto(aReportar.cuerpo, 60)}
        />
      )}
      <ConfirmarDialog
        open={aBorrar !== null}
        onOpenChange={(v) => (!v && !borrando ? setABorrar(null) : undefined)}
        titulo="Borrar comentario"
        cuerpo="Este comentario desaparecerá del hilo. No se puede deshacer."
        confirmar="Borrar"
        peligroso
        pendiente={borrando}
        onConfirmar={() => void borrarComentario()}
      />
    </div>
  );
}
