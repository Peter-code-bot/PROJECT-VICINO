"use client";

import { useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Check, X, Loader2, Inbox } from "lucide-react";
import { formatRelativeTime } from "@vicino/shared";
import { useInfiniteCursor } from "@/hooks/use-infinite-cursor";
import { BotonActualizar } from "@/components/shared/boton-actualizar";
import { UserAvatar } from "@/components/ui/user-avatar";
import { cargarSolicitudes, resolverSolicitud } from "@/app/(marketplace)/comunidades/actions";
import { avisarError } from "@/lib/avisar-error";
import { sinLanzar } from "@/lib/sin-lanzar";
import { MENSAJE_GENERICO, MENSAJE_LISTA_SIN_CONEXION } from "@/lib/comunidades/errores";
import type { SolicitudEnCola, CursorComunidad } from "@/lib/comunidades/tipos";

const PAGINA = 30;

interface Props {
  communityId: string;
  iniciales: SolicitudEnCola[];
  cursor: CursorComunidad | null;
  error?: string;
  /** Entro alguien, o pudo entrar: los numeros se vuelven a leer. */
  onCambio?: () => void;
}

/**
 * Cola de solicitudes de una comunidad privada. La ven owner y moderadores
 * (decision 5). Aceptar o rechazar quita la fila al instante; si la base
 * dice que no (23514 porque quien pide ya esta en 20 comunidades, 42501
 * por bloqueo), la fila vuelve y el motivo sale en un toast. Si la base dice
 * que ya no estaba pendiente (P0002: otra persona del mando la resolvio
 * antes, o quien pedia la cancelo), la fila NO vuelve: ya no existe.
 */
export function SolicitudesCola({ communityId, iniciales, cursor, error: errorInicial, onCambio }: Props) {
  const [enCurso, setEnCurso] = useState<string | null>(null);
  const { items, isLoading, hasMore, error, loadMore, removeItem, setItems } = useInfiniteCursor<
    SolicitudEnCola,
    CursorComunidad
  >({
    // El gancho culpa a la conexion de todo lo que se lanza: desde una pagina de otra version hay que actualizarla.
    action: async ({ cursor: c, limit }) => {
      const r = await sinLanzar(
        cargarSolicitudes({ community_id: communityId, cursor: c, limit }),
        MENSAJE_LISTA_SIN_CONEXION,
      );
      return "items" in r ? r : { items: [], nextCursor: c, error: r.error };
    },
    initialItems: iniciales,
    initialCursor: cursor,
    limit: PAGINA,
  });

  async function resolver(s: SolicitudEnCola, aceptar: boolean) {
    if (enCurso) return;
    setEnCurso(s.id);
    const indice = items.findIndex((x) => x.id === s.id);
    removeItem((x) => x.id === s.id);
    const r = await sinLanzar(
      resolverSolicitud({ request_id: s.id, aceptar, community_id: communityId }),
      MENSAJE_GENERICO,
    );
    setEnCurso(null);
    if ("error" in r) {
      // Vuelve a su sitio: el orden de la cola es por fecha y se respeta.
      setItems((prev) => {
        const copia = [...prev];
        copia.splice(Math.min(indice, copia.length), 0, s);
        return copia;
      });
      avisarError(r.error);
      // El error tambien puede ser un corte, y la persona ya haber entrado.
      if (aceptar) onCambio?.();
      return;
    }
    // Rechazar no cambia ningun conteo, pero la otra persona pudo aceptarla.
    if (aceptar || r.data.resueltaPorOtro) onCambio?.();
    if (r.data.resueltaPorOtro) {
      toast.info(`La solicitud de ${s.user_nombre} ya la resolvió otra persona.`);
      return;
    }
    toast.success(aceptar ? `${s.user_nombre} ya es parte de la comunidad` : "Solicitud rechazada");
  }

  if (errorInicial) {
    return <p className="py-6 text-center text-sm text-[color:var(--fg-muted)]">{errorInicial}</p>;
  }

  return (
    <div className="space-y-2">
      {items.length === 0 && !isLoading && (
        <div className="py-8 text-center">
          <div className="mx-auto mb-2 inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-[color:var(--card-2)]">
            <Inbox className="h-6 w-6 text-[color:var(--fg-muted)]" />
          </div>
          <p className="text-sm text-[color:var(--fg-muted)]">No hay solicitudes pendientes.</p>
        </div>
      )}
      <ul className="divide-y divide-[color:var(--border)]/15 overflow-hidden rounded-2xl bg-[color:var(--sidebar-bg)]">
        {items.map((s) => (
          <li key={s.id} className="flex items-start gap-3 p-4">
            <Link href={`/vendedor/${s.user_id}`} className="shrink-0">
              <UserAvatar src={s.user_foto} name={s.user_nombre} size="md" />
            </Link>
            <div className="min-w-0 flex-1">
              <Link href={`/vendedor/${s.user_id}`} className="block truncate text-sm font-semibold text-[color:var(--fg)]">
                {s.user_nombre}
              </Link>
              <p suppressHydrationWarning className="text-[11px] text-[color:var(--fg-dim)]">{formatRelativeTime(s.created_at)}</p>
              {s.mensaje && (
                <p className="mt-1 whitespace-pre-wrap break-words text-[13px] leading-relaxed text-[color:var(--fg-muted)]">
                  {s.mensaje}
                </p>
              )}
            </div>
            <div className="flex shrink-0 gap-1.5">
              <button
                type="button"
                onClick={() => void resolver(s, false)}
                disabled={enCurso !== null}
                aria-label={`Rechazar a ${s.user_nombre}`}
                className="flex h-9 w-9 items-center justify-center rounded-full bg-[color:var(--card)] text-[color:var(--fg-muted)] shadow-[inset_0_0_0_1px_var(--border)] transition-colors hover:text-[color:var(--danger)] disabled:opacity-50"
              >
                {enCurso === s.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <X className="h-4 w-4" />}
              </button>
              <button
                type="button"
                onClick={() => void resolver(s, true)}
                disabled={enCurso !== null}
                aria-label={`Aceptar a ${s.user_nombre}`}
                className="flex h-9 w-9 items-center justify-center rounded-full bg-[color:var(--brand)] text-white transition-colors hover:bg-[color:var(--brand-dark)] disabled:opacity-50"
              >
                <Check className="h-4 w-4" />
              </button>
            </div>
          </li>
        ))}
      </ul>
      {hasMore && (
        <button
          type="button"
          onClick={() => void loadMore()}
          disabled={isLoading}
          className="mx-auto flex h-9 items-center gap-2 rounded-full bg-[color:var(--card-2)] px-4 text-[13px] font-semibold text-[color:var(--fg)] shadow-[inset_0_0_0_1px_var(--border)] disabled:opacity-60"
        >
          {isLoading && <Loader2 className="h-4 w-4 animate-spin" />}
          Cargar más
        </button>
      )}
      {error && <p className="text-center text-xs text-[color:var(--fg-muted)]">{error}</p>}
      {error && <BotonActualizar mensaje={error} />}
    </div>
  );
}
