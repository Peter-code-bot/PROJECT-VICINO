"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Bookmark, ChevronRight, Loader2 } from "lucide-react";
import { BotonActualizar } from "@/components/shared/boton-actualizar";
import { useInfiniteCursor } from "@/hooks/use-infinite-cursor";
import { pideActualizar } from "@/lib/avisar-error";
import { alDia } from "@/lib/comunidades/al-dia";
import type { CursorComunidad, PostComunidad } from "@/lib/comunidades/tipos";
import { enSegundoPlano } from "@/lib/net/segundo-plano";
import { avisoDeCorte } from "@/lib/sin-lanzar";
import { PostCard } from "./post-card";

const cargarPublicacionesGuardadas = enSegundoPlano("cargarPublicacionesGuardadas");

type Pagina = Awaited<ReturnType<typeof cargarPublicacionesGuardadas>>;

function usePrimeraPagina(limit: number) {
  const [intento, setIntento] = useState(0);
  const [pagina, setPagina] = useState<Pagina | null>(null);

  useEffect(() => {
    let vigente = true;
    alDia(() => cargarPublicacionesGuardadas({ cursor: null, limit })).then(
      (resultado) => { if (vigente) setPagina(resultado); },
      (fallo: unknown) => {
        if (vigente) setPagina({ items: [], nextCursor: null, total: 0, error: avisoDeCorte(fallo, "No se pudieron cargar las publicaciones guardadas.") });
      },
    );
    return () => { vigente = false; };
  }, [intento, limit]);

  function reintentar() {
    setPagina(null);
    setIntento((prev) => prev + 1);
  }

  return { pagina, reintentar };
}

export function AccesoPublicacionesGuardadas({ onAbrir, recuperarFoco = false }: { onAbrir: () => void; recuperarFoco?: boolean }) {
  // El contador refleja solo las publicaciones a las que todavía tengo acceso.
  const { pagina } = usePrimeraPagina(1);
  const botonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (recuperarFoco) botonRef.current?.focus();
  }, [recuperarFoco]);
  return (
    <button
      ref={botonRef}
      type="button"
      onClick={onAbrir}
      className="flex min-h-14 w-full items-center gap-3 rounded-2xl bg-[color:var(--sidebar-bg)] px-4 py-3 text-left text-sm font-semibold text-fg shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg"
    >
      <Bookmark className="h-5 w-5 shrink-0" aria-hidden="true" />
      <span className="flex-1">Publicaciones guardadas</span>
      {pagina && !pagina.error && (
        <span aria-label={`${pagina.total} publicaciones guardadas`} className="text-sm font-medium tabular-nums text-fg-muted">
          {pagina.total}
        </span>
      )}
      {pagina === null && <Loader2 className="h-4 w-4 animate-spin text-fg-muted" aria-hidden="true" />}
      <ChevronRight className="h-5 w-5 shrink-0 text-fg-muted" aria-hidden="true" />
    </button>
  );
}

interface GuardadasProps {
  userId: string;
  onVolver: () => void;
  onGuardada: (postId: string, guardada: boolean) => void;
  onBorrada: (postId: string) => void;
}

export function PublicacionesGuardadas({ userId, onVolver, onGuardada, onBorrada }: GuardadasProps) {
  // Revalidar el acceso cada vez que se abre la lista; no conservar una copia
  // oculta de los posts mientras se navega por otras pestañas.
  const { pagina, reintentar } = usePrimeraPagina(30);
  const tituloRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => { tituloRef.current?.focus(); }, []);
  return (
    <section aria-labelledby="guardadas-titulo" className="space-y-3">
      <div className="flex items-center gap-2">
        <button type="button" onClick={onVolver} aria-label="Volver a Mis comunidades" className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-fg focus-visible:outline-2 focus-visible:outline-fg">
          <ArrowLeft className="h-5 w-5" aria-hidden="true" />
        </button>
        <h2 id="guardadas-titulo" ref={tituloRef} tabIndex={-1} className="font-heading text-lg font-semibold text-fg">Publicaciones guardadas</h2>
      </div>
      {pagina === null ? (
        <p role="status" className="flex items-center justify-center gap-2 py-12 text-sm text-fg-muted">
          <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />Cargando publicaciones guardadas…
        </p>
      ) : pagina.error ? (
        <div className="space-y-3 py-10 text-center">
          <p role="alert" className="text-sm text-fg-muted">{pagina.error}</p>
          <BotonActualizar mensaje={pagina.error} />
          {!pideActualizar(pagina.error) && (
            <button type="button" onClick={reintentar} className="min-h-12 px-4 text-sm font-semibold text-fg underline">Reintentar</button>
          )}
        </div>
      ) : (
        <ListadoGuardadas inicial={pagina} userId={userId} onGuardada={onGuardada} onBorrada={onBorrada} />
      )}
    </section>
  );
}

function ListadoGuardadas({ inicial, userId, onGuardada, onBorrada }: {
  inicial: Pagina;
  userId: string;
  onGuardada: GuardadasProps["onGuardada"];
  onBorrada: GuardadasProps["onBorrada"];
}) {
  const [total, setTotal] = useState(inicial.total);
  const { items, hasMore, error, isLoading, loadMore, setItems, removeItem } = useInfiniteCursor<PostComunidad, CursorComunidad>({
    // El total es el de la apertura menos las retiradas confirmadas durante
    // esta visita. Una página en vuelo puede traer un total anterior a una retirada.
    action: cargarPublicacionesGuardadas,
    initialItems: inicial.items,
    initialCursor: inicial.nextCursor,
    limit: 30,
    getKey: (post) => post.id,
  });

  function retirar(postId: string) {
    removeItem((post) => post.id === postId);
    setTotal((prev) => Math.max(0, prev - 1));
  }

  return (
    <div className="space-y-3">
      <p aria-live="polite" className="text-xs text-fg-muted">{total} {total === 1 ? "publicación guardada" : "publicaciones guardadas"}</p>
      {items.length === 0 && !hasMore && !isLoading && !error && (
        <div className="py-14 text-center">
          <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-[color:var(--sidebar-bg)] text-fg-muted">
            <Bookmark className="h-7 w-7" aria-hidden="true" />
          </div>
          <p className="text-sm font-medium text-fg">Aún no tienes publicaciones guardadas</p>
          <p className="mt-1 text-xs text-fg-muted">Guarda una publicación desde su menú para encontrarla aquí.</p>
        </div>
      )}
      {items.map((post) => (
        <PostCard
          key={post.id}
          post={post}
          currentUserId={userId}
          puedoReaccionar={false}
          conComunidad
          onCambio={(id, cambios) => setItems((prev) => prev.map((item) => item.id === id ? { ...item, ...cambios } : item))}
          onGuardada={(id, guardada) => {
            onGuardada(id, guardada);
            if (!guardada) retirar(id);
          }}
          onBorrada={(id) => { retirar(id); onBorrada(id); }}
        />
      ))}
      {error && <p role="alert" className="text-center text-sm text-fg-muted">{error}</p>}
      {error && <BotonActualizar mensaje={error} />}
      {hasMore && !(error && pideActualizar(error)) && (
        <button type="button" disabled={isLoading} onClick={() => void loadMore()} className="flex min-h-12 w-full items-center justify-center gap-2 text-sm font-semibold text-fg">
          {isLoading ? <><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />Cargando…</> : error ? "Reintentar" : "Cargar más publicaciones"}
        </button>
      )}
    </div>
  );
}
