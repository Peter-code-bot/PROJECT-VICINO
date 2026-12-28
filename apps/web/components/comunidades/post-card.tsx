"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import {
  Bookmark,
  Heart,
  ImageOff,
  MessageCircle,
  MoreVertical,
  Flag,
  Send,
  Share2,
  Trash2,
  Lock,
  Pin,
  PinOff,
  X,
} from "lucide-react";
import { formatRelativeTime } from "@vicino/shared";
import { esNivel } from "@/lib/perfil/confianza";
import { cn } from "@/lib/utils";
import { cortarTexto } from "@/lib/cortar-texto";
import { hapticLight } from "@/lib/haptics";
import { enlaceAlChat } from "@/lib/chat/entrada-chat";
import { useFocoEnVentana } from "@/hooks/use-foco-en-ventana";
import { useOptimisticMutation } from "@/hooks/use-optimistic-mutation";
import { UserAvatar } from "@/components/ui/user-avatar";
import { PublicationOptionsSheet, type PublicationOption } from "@/components/shared/publication-options-sheet";
import { InsigniasDeConfianza } from "@/components/shared/insignias-de-confianza";
import { ReportModal } from "@/components/moderation/report-modal";
import { alternarLike, eliminarPublicacion } from "@/app/(marketplace)/comunidades/actions";
import { fijarPublicacion, establecerPublicacionGuardada } from "@/app/(marketplace)/comunidades/acciones-muro";
import { createClient } from "@/lib/supabase/client";
import { cambiando } from "@/lib/comunidades/al-dia";
import {
  FIRMA_TTL_SEGUNDOS,
  firmarImagenesComunidad,
  leerImagenes,
} from "@/lib/comunidades/media";
import type { PostComunidad } from "@/lib/comunidades/tipos";
import type { EventoConFoto } from "@/lib/comunidades/eventos/vista-evento";
import { ConfirmarDialog } from "./confirmar-dialog";
import { EventoTarjeta } from "./eventos/evento-tarjeta";

/** Identidad estable para el caso sin firmas: evita repintados por un Map nuevo. */
const SIN_FIRMAS: ReadonlyMap<string, string> = new Map<string, string>();

/** Se renueva la firma 5 minutos antes de que caduque la de una hora. */
const MARGEN_FIRMA_MS = 5 * 60 * 1000;

/**
 * Convierte rutas del bucket privado community-media en URLs utilizables.
 *
 * NO se reutiliza useFirmasAdjuntos: ese hook firma contra chat-media, con el
 * bucket escrito dentro de firmarAdjuntos. Pasarle rutas de comunidades
 * devolveria un mapa vacio y la tarjeta pintaria "no disponible" sin que nada
 * fallara a la vista.
 *
 * Todo el setState ocurre DESPUES del await, y `cargando` se deriva de la clave
 * pedida: asi el hueco gris se convierte en la foto —o en el icono de "no
 * disponible" si la firma no llego— y no se queda girando para siempre.
 */
function useFirmasComunidad(rutas: string[]): {
  firmas: ReadonlyMap<string, string>;
  cargando: boolean;
} {
  const [firmado, setFirmado] = useState<{ clave: string; firmas: Map<string, string> } | null>(null);
  const clave = rutas.join("|");

  useEffect(() => {
    if (clave === "") return;
    let cancelado = false;
    let temporizador: ReturnType<typeof setTimeout> | undefined;

    async function pedir(): Promise<void> {
      const nuevas = await firmarImagenesComunidad(createClient(), rutas);
      if (cancelado) return;
      setFirmado({ clave, firmas: nuevas });
      // Una publicacion con fotos puede quedarse en pantalla mas de una hora:
      // sin renovar, la firma caduca mientras se mira y la foto se rompe.
      temporizador = setTimeout(
        () => void pedir(),
        Math.max(MARGEN_FIRMA_MS, FIRMA_TTL_SEGUNDOS * 1000 - MARGEN_FIRMA_MS),
      );
    }

    void pedir();
    return () => {
      cancelado = true;
      if (temporizador) clearTimeout(temporizador);
    };
    // Se compara por CONTENIDO y no por identidad: `rutas` se recalcula en cada
    // render y con el array pelado en las dependencias el efecto se dispararia
    // siempre, pidiendo firmas nuevas en bucle.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clave]);

  return {
    firmas: firmado?.clave === clave ? firmado.firmas : SIN_FIRMAS,
    cargando: rutas.length > 0 && firmado?.clave !== clave,
  };
}

/**
 * La cuadricula de imagenes de una publicacion o de un comentario.
 *
 * Se exporta porque el hilo pinta los comentarios con su propio marcado (no
 * pasa por PostCard) y las imagenes de un comentario tienen que verse igual.
 *
 * Cada hueco reserva su sitio con aspect-ratio ANTES de tener la URL firmada.
 * La columna solo guarda rutas —no el tamano, como si hace el chat— asi que la
 * proporcion es fija: sin ese hueco reservado, el muro pega un salto cuando
 * cada foto termina de cargar y te saca de donde estabas leyendo.
 */
export function ImagenesPublicacion({
  rutas,
  autorNombre,
  className,
}: {
  rutas: string[];
  /** Para el texto alternativo: lo unico honesto que se sabe de la imagen. */
  autorNombre: string;
  className?: string;
}) {
  const { firmas, cargando } = useFirmasComunidad(rutas);
  const [abierta, setAbierta] = useState<string | null>(null);

  useEffect(() => {
    if (!abierta) return;
    function esc(e: KeyboardEvent) {
      if (e.key === "Escape") setAbierta(null);
    }
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [abierta]);

  const ventanaRef = useRef<HTMLDivElement>(null);
  useFocoEnVentana(abierta !== null, ventanaRef);

  if (rutas.length === 0) return null;
  const sola = rutas.length === 1;

  return (
    <>
      <div
        className={cn(
          "grid gap-1 overflow-hidden rounded-xl",
          sola ? "grid-cols-1" : "grid-cols-2",
          className,
        )}
      >
        {rutas.map((ruta, i) => {
          const url = firmas.get(ruta);
          const alternativo = `Imagen ${i + 1} de ${rutas.length} publicada por ${autorNombre}`;
          return (
            <button
              key={ruta}
              type="button"
              onClick={() => url && setAbierta(url)}
              disabled={!url}
              aria-label={url ? `Ver ${alternativo}` : "Imagen no disponible"}
              className={cn(
                "relative block w-full overflow-hidden bg-[color:var(--card-2)]",
                url ? "cursor-zoom-in" : "cursor-default",
                // Con tres, la ultima ocupa el ancho entero: en una rejilla de
                // dos columnas dejaria un hueco vacio al lado.
                sola ? "aspect-[4/3]" : rutas.length === 3 && i === 2 ? "col-span-2 aspect-[2/1]" : "aspect-square",
              )}
            >
              {url ? (
                // <img> y no next/image: la fuente es una URL FIRMADA de un
                // bucket privado, con su token en la query. El optimizador de
                // Next la volveria a pedir desde el servidor y la cachearia por
                // URL -- o sea, cachearia el token.
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={url}
                  alt={alternativo}
                  loading="lazy"
                  decoding="async"
                  className="h-full w-full object-cover"
                />
              ) : cargando ? (
                <span className="block h-full w-full animate-pulse bg-[color:var(--card)]" />
              ) : (
                <span className="flex h-full w-full items-center justify-center">
                  <ImageOff className="h-5 w-5 text-[color:var(--fg-dim)]" aria-hidden="true" />
                </span>
              )}
            </button>
          );
        })}
      </div>

      {abierta && (
        // Mas de 50: BottomNav lleva z-50 y va despues del contenido, asi que con la misma capa la barra queda encima.
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/90 p-4"
          onClick={() => setAbierta(null)}
          data-modal-open="true"
          ref={ventanaRef}
          role="dialog"
          aria-modal="true"
          aria-label="Imagen ampliada"
        >
          <button
            type="button"
            onClick={() => setAbierta(null)}
            aria-label="Cerrar"
            className="absolute right-4 top-[calc(1rem+env(safe-area-inset-top))] rounded-full bg-white/10 p-2 text-white after:absolute after:-inset-1 after:content-['']"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
          {/* object-contain declarado: es justo lo que le faltaba al visor de
              producto y hacia que ahi las fotos salieran recortadas. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={abierta}
            alt="Imagen ampliada de la publicación"
            className="max-h-full max-w-full object-contain"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}
    </>
  );
}

/** Copy exacto de la decision 11. No se toca. */
export const COPY_BORRAR_PUBLICACION =
  "Si borras esta publicación se borran también los comentarios que otras personas escribieron en ella. No se puede deshacer.";

interface PostCardProps {
  post: PostComunidad;
  /** Sesion actual, para saber si es propia. */
  currentUserId: string | null;
  /** true si el mando local (owner/moderador) puede borrarla aunque no sea suya. */
  puedoModerar?: boolean;
  /**
   * false para quien no es miembro (o la comunidad no esta viva): el corazon
   * no dispara la RPC -- que responderia 42501 tras un parpadeo optimista --
   * sino un aviso de que hay que unirse.
   */
  puedoReaccionar?: boolean;
  /** Para el aviso de "unete a X": si falta, se dice "la comunidad". */
  nombreComunidad?: string;
  /** Muestra el nombre de la comunidad (muro unificado). */
  conComunidad?: boolean;
  /** Si es la cabecera del hilo, el cuerpo no se recorta y no enlaza a si misma. */
  esCabeceraDeHilo?: boolean;
  onBorrada?: (postId: string) => void;
  /** Reacciones y comentarios actualizados (para que el padre refleje conteos). */
  onCambio?: (postId: string, cambios: Partial<PostComunidad>) => void;
  onGuardada?: (postId: string, guardada: boolean) => void;
  /**
   * El evento de esta publicacion (eventos_de_publicaciones): la tarjeta
   * compacta toma el lugar del texto, que es el titulo del evento. Lleva los NULL reales y la foto firmada (EventoConFoto);
   * una fila de EventoDePublicacion cabe tal cual.
   */
  evento?: EventoConFoto;
  /** Pinta la etiqueta "Fijada" (en el bloque de fijadas y en su lugar del muro). */
  fijada?: boolean;
  /**
   * El mando: el menu suma "Fijar" o "Quitar de fijadas". Solo lo pasan el
   * muro y las fijadas, que pintan publicaciones raiz; los comentarios no
   * pasan por PostCard.
   */
  puedoFijar?: boolean;
  /** La base confirmo fijar o quitar: el padre mueve el bloque de fijadas y la etiqueta. */
  onFijada?: (post: PostComunidad, fijada: boolean) => void;
}

export function PostCard({
  post,
  currentUserId,
  puedoModerar = false,
  puedoReaccionar = true,
  nombreComunidad,
  conComunidad = false,
  esCabeceraDeHilo = false,
  onBorrada,
  onCambio,
  onGuardada,
  evento,
  fijada = false,
  puedoFijar = false,
  onFijada,
}: PostCardProps) {
  const [local, setLocal] = useState<PostComunidad>(post);
  const [reportar, setReportar] = useState(false);
  const [confirmarBorrar, setConfirmarBorrar] = useState(false);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- resincronizar con la fila fresca del padre
    setLocal(post);
  }, [post]);

  function aplicar(cambios: Partial<PostComunidad>) {
    setLocal((prev) => ({ ...prev, ...cambios }));
    onCambio?.(local.id, cambios);
  }

  // De las listas que esperan a lo que va en camino (lib/comunidades/al-dia.ts), solo la de guardadas pinta este corazon.
  const like = useOptimisticMutation((quiere: boolean) => {
    const cambio = alternarLike(local.id, quiere);
    return local.guardada ? cambiando(cambio) : cambio;
  }, {
    onMutate: (quiere) => {
      const previo = { le_di_like: local.le_di_like, likes_count: local.likes_count };
      aplicar({
        le_di_like: quiere,
        likes_count: Math.max(0, previo.likes_count + (quiere ? 1 : -1)),
      });
      return () => aplicar(previo);
    },
    onSuccess: (r) => {
      if ("data" in r) aplicar({ le_di_like: r.data.le_di_like, likes_count: r.data.likes_count });
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "No se pudo reaccionar"),
  });

  const borrar = useOptimisticMutation(() => eliminarPublicacion(local.id), {
    onSuccess: (r) => {
      setConfirmarBorrar(false);
      if ("data" in r && r.data.borrado) {
        toast.success("Publicación borrada");
        onBorrada?.(local.id);
      } else {
        // Idempotente: ya no existia. Se quita igual de la lista.
        onBorrada?.(local.id);
      }
    },
    onError: (err) => {
      setConfirmarBorrar(false);
      toast.error(err instanceof Error ? err.message : "No se pudo borrar");
    },
  });

  // Sin cambio optimista: la base decide el tope de 3 y el bloque de arriba
  // solo cambia con su respuesta. El error (el tope, por ejemplo) ya viene
  // traducido por la accion con traducirErrorComunidad.
  const fijar = useOptimisticMutation((quiereFijar: boolean) => fijarPublicacion(local.id, quiereFijar), {
    onSuccess: (r) => {
      if (!("data" in r)) return;
      toast.success(r.data.fijada ? "Publicación fijada" : "Publicación quitada de fijadas");
      onFijada?.(local, r.data.fijada);
    },
    onError: (err, quiereFijar) =>
      toast.error(
        err instanceof Error ? err.message : quiereFijar ? "No se pudo fijar la publicación" : "No se pudo quitar de fijadas",
      ),
  });

  const guardar = useOptimisticMutation((guardada: boolean) => cambiando(establecerPublicacionGuardada(local.id, guardada)), {
    onSuccess: (r) => {
      if ("data" in r) {
        aplicar({ guardada: r.data.guardada });
        onGuardada?.(local.id, r.data.guardada);
        toast.success(r.data.guardada ? "Publicación guardada" : "Publicación quitada de guardadas");
      }
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : "No se pudo guardar la publicación"),
  });

  const esPropia = currentUserId !== null && currentUserId === local.author_id;
  const puedoBorrar = currentUserId !== null && (esPropia || (local.puedo_moderar ?? puedoModerar));
  const hrefHilo = `/comunidades/${local.community_id}/publicacion/${local.id}`;
  const tiempoRelativo = formatRelativeTime(local.created_at);
  const opciones: PublicationOption[] = [];
  if (currentUserId && (local.guardada || local.puedo_guardar !== false)) opciones.push({
    label: local.guardada ? "Quitar de guardadas" : "Guardar publicación",
    icon: <Bookmark aria-hidden="true" className={local.guardada ? "fill-current" : undefined} />,
    disabled: guardar.isPending || like.isPending,
    onSelect: () => void guardar.mutate(!local.guardada),
  });
  opciones.push({ label: "Compartir publicación", icon: <Share2 aria-hidden="true" />, opensShare: true });
  if (currentUserId && !esPropia) opciones.push({ label: "Reportar publicación", icon: <Flag aria-hidden="true" />, onSelect: () => setReportar(true), afterClose: true });
  if (currentUserId && puedoFijar) opciones.push({
    label: fijada ? "Quitar de fijadas" : "Fijar",
    icon: fijada ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />,
    disabled: fijar.isPending,
    onSelect: () => void fijar.mutate(!fijada),
  });
  if (puedoBorrar) opciones.push({ label: "Borrar publicación", icon: <Trash2 aria-hidden="true" />, destructive: true, onSelect: () => setConfirmarBorrar(true), afterClose: true });
  const puedeReaccionar = local.puedo_reaccionar ?? puedoReaccionar;
  // La columna llega como unknown hasta que se regeneren los tipos, y ademas es
  // contenido de otra persona: se comprueba la forma antes de pintarla.
  const imagenes = useMemo(() => leerImagenes(local.imagenes), [local.imagenes]);
  // Sin sesion el enlace de chat no lleva a ningun sitio: /chat redirige a
  // login y el destino pierde el ?seller, asi que se acabaria en la bandeja
  // vacia sin entender por que.
  const puedoEscribirle = currentUserId !== null && !esPropia;
  // Con imagenes el texto puede venir vacio (asi lo acepta la RPC): pintar un
  // parrafo vacio dejaria un hueco con su interlineado encima de las fotos.
  const hayTexto = local.cuerpo.trim().length > 0;
  // La publicacion de un evento es su titulo: con el evento a la mano, la
  // tarjeta toma ese lugar. Va suelta y NO dentro del enlace al hilo: la
  // tarjeta ya es un enlace entero, y un enlace dentro de otro rompe la
  // navegacion. Al hilo se sigue llegando por "Comentar".
  const cuerpo = evento ? (
    <EventoTarjeta evento={evento} communityId={evento.community_id} compacta />
  ) : !hayTexto ? null : esCabeceraDeHilo ? (
    <p className="whitespace-pre-wrap break-words text-[15px] leading-relaxed text-[color:var(--fg)]">{local.cuerpo}</p>
  ) : (
    <Link href={hrefHilo} className="block">
      <p className="whitespace-pre-wrap break-words text-[15px] leading-relaxed text-[color:var(--fg)] line-clamp-6">
        {local.cuerpo}
      </p>
    </Link>
  );

  return (
    <article className="rounded-2xl bg-[color:var(--sidebar-bg)] p-4 shadow-[0_3px_9px_rgba(26,26,46,.13)]">
      {fijada && (
        <p className="mb-2 flex items-center gap-1 text-[11px] font-bold text-brand-texto">
          <Pin className="h-3 w-3" aria-hidden="true" />
          Fijada
        </p>
      )}
      <div className="flex items-start gap-3">
        <Link href={`/vendedor/${local.author_id}`} aria-label={local.author_nombre}>
          <UserAvatar src={local.author_foto} name={local.author_nombre} size="md" />
        </Link>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <Link href={`/vendedor/${local.author_id}`} className="truncate text-sm font-semibold text-[color:var(--fg)]">
              {local.author_nombre}
            </Link>
            {(local.author_verificada || esNivel(local.author_trust_level)) && (
              <InsigniasDeConfianza cuenta={{ is_verified: local.author_verificada, trust_level: local.author_trust_level }} />
            )}
          </div>
          {conComunidad && (
            <Link href={`/comunidades/${local.community_id}`} className="flex w-fit max-w-full items-center gap-1 text-xs font-medium text-[#3D3D48] hover:underline dark:text-fg-muted">
              {local.community_es_privada && <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />}
              <span className="truncate">{local.community_nombre}</span>
            </Link>
          )}
        </div>
        <PublicationOptionsSheet
          trigger={(
            <button type="button" aria-label="Más opciones" className="-mr-1.5 -mt-1 inline-flex size-11 shrink-0 items-center justify-center rounded-full border-0 bg-transparent p-1.5 text-fg-muted shadow-none hover:text-fg">
              <MoreVertical size={18} aria-hidden="true" />
            </button>
          )}
          options={opciones}
          share={{ pathname: hrefHilo, private: local.community_es_privada ?? false }}
        />
      </div>

      {cuerpo && <div className="mt-3">{cuerpo}</div>}

      {imagenes.length > 0 && (
        <ImagenesPublicacion rutas={imagenes} autorNombre={local.author_nombre} className="mt-3" />
      )}

      <div className="mt-3 flex flex-wrap items-center gap-1">
        <button
          type="button"
          onClick={() => {
            void hapticLight();
            if (!puedeReaccionar) {
              // Decision 3: el muro de una publica se ve desde fuera, pero
              // reaccionar exige pertenencia. Sin viaje al servidor ni parpadeo.
              toast.info(`Únete a ${nombreComunidad ?? "la comunidad"} para reaccionar`);
              return;
            }
            void like.mutate(!local.le_di_like);
          }}
          disabled={guardar.isPending}
          aria-disabled={!puedeReaccionar || undefined}
          aria-pressed={local.le_di_like}
          aria-label={local.le_di_like ? "Quitar me gusta" : "Me gusta"}
          data-interaccion-control="reaccion_comunidad"
          className={cn(
            "inline-flex h-11 min-w-11 items-center justify-center gap-1.5 px-1 text-[13px] font-semibold transition-transform active:scale-95 text-fg-muted focus-visible:outline-2 focus-visible:outline-brand-hi",
            !puedeReaccionar && "opacity-60",
          )}
        >
          <Heart className={cn("size-[22px]", local.le_di_like && "fill-current text-corazon")} aria-hidden="true" />
          {local.likes_count > 0 ? local.likes_count : ""}
        </button>
        {esCabeceraDeHilo ? (
          <span className="inline-flex h-11 min-w-11 items-center justify-center gap-1.5 px-1.5 text-[13px] font-semibold text-fg-muted" aria-label={`${local.comentarios_count} comentarios`}>
            <MessageCircle className="size-5" aria-hidden="true" />
            {local.comentarios_count > 0 ? local.comentarios_count : ""}
          </span>
        ) : (
          <Link
            href={hrefHilo}
            aria-label={`Comentar, ${local.comentarios_count} comentarios`}
            className="inline-flex h-11 min-w-11 items-center justify-center gap-1.5 px-1.5 text-[13px] font-semibold text-fg-muted transition-colors hover:text-fg focus-visible:outline-2 focus-visible:outline-brand-hi"
          >
            <MessageCircle className="size-5" aria-hidden="true" />
            {local.comentarios_count > 0 ? local.comentarios_count : ""}
          </Link>
        )}

        {puedoEscribirle && (
          <Link
            {...enlaceAlChat({ vendedorId: local.author_id })}
            aria-label={`Escribirle a ${local.author_nombre} por chat`}
            className="inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-[13px] font-semibold text-brand-texto transition-colors hover:bg-[color:var(--brand-tint-strong)]"
          >
            <Send className="h-4 w-4" aria-hidden="true" />
            Mensaje
          </Link>
        )}
        {/* La fecha relativa puede avanzar un minuto entre el HTML y la hidratación. */}
        <time suppressHydrationWarning dateTime={local.created_at} title={tiempoRelativo} className="ml-auto shrink-0 whitespace-nowrap self-end pb-1 text-[11px] text-fg-muted">
          {tiempoRelativo.replace(/^hace (\d+) minutos?$/, "hace $1 min").replace(/^hace (\d+) horas?$/, "hace $1 h").replace(/^hace (\d+) días?$/, "hace $1 d")}
        </time>
      </div>

      <ReportModal
        open={reportar}
        onClose={() => setReportar(false)}
        targetType="community_post"
        targetId={local.id}
        // Una publicacion de solo imagenes no tiene texto que ensenarle a quien
        // modera: decirlo es mejor que mandarle una etiqueta vacia.
        targetLabel={hayTexto ? cortarTexto(local.cuerpo, 60) : "Publicación con imágenes"}
      />
      <ConfirmarDialog
        open={confirmarBorrar}
        onOpenChange={setConfirmarBorrar}
        titulo="Borrar publicación"
        cuerpo={COPY_BORRAR_PUBLICACION}
        confirmar="Borrar"
        peligroso
        pendiente={borrar.isPending}
        onConfirmar={() => void borrar.mutate(undefined)}
      />
    </article>
  );
}
