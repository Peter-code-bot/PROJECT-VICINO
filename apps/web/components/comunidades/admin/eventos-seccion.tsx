"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Ban, Pencil, Plus, Users } from "lucide-react";
import { BotonActualizar } from "@/components/shared/boton-actualizar";
import { avisarError } from "@/lib/avisar-error";
import { avisoDeCorte } from "@/lib/sin-lanzar";
import { cn } from "@/lib/utils";
import { MENSAJE_LISTA_SIN_CONEXION, MENSAJE_SE_PUEDE_REPETIR } from "@/lib/comunidades/errores";
import { estadoDelEvento, type EventoConFoto } from "@/lib/comunidades/eventos/vista-evento";
import { cancelarEvento, cargarEventos } from "@/app/(marketplace)/comunidades/acciones-eventos";
import { ConfirmarDialog } from "../confirmar-dialog";
import { EventoTarjeta } from "../eventos/evento-tarjeta";
import { EventoFormSheet } from "../eventos/evento-form-sheet";
import { AsistentesSheet } from "./asistentes-sheet";

interface EventosSeccionProps {
  communityId: string;
  /** Mi id: para el borrador del formulario. */
  miUserId: string;
  /** Los proximos, cancelados incluidos, como los leyo la pagina. */
  iniciales: EventoConFoto[];
  /** Si la primera lectura fallo, ya traducido. */
  error?: string;
  /** Se guardo o se cancelo un evento, o pudo pasar: los numeros se vuelven a leer. */
  onCambio?: () => void;
}

const CLASE_BOTON =
  "inline-flex h-11 items-center gap-1.5 rounded-full bg-[color:var(--card-2)] px-3.5 text-[13px] font-semibold text-[color:var(--fg)] shadow-[inset_0_0_0_1px_var(--border)] transition-shadow hover:shadow-[inset_0_0_0_1px_var(--brand-hi)] disabled:opacity-50";

/** Un minuto: un evento que termina con la pagina abierta sale solo de la lista. */
const REFRESCO_MS = 60_000;

function esCancelado(evento: EventoConFoto): boolean {
  return typeof evento.cancelado_at === "string" && evento.cancelado_at.length > 0;
}

/**
 * Administrar > Eventos: crear, y en cada evento proximo editarlo, cancelarlo
 * o ver quien asiste. Uno cancelado ya no se edita ni se cancela; uno que
 * termino no esta en la lista. Los botones van FUERA de la tarjeta, que es un
 * enlace entero a la pagina del evento.
 */
export function EventosSeccion({ communityId, miUserId, iniciales, error, onCambio }: EventosSeccionProps) {
  const [eventos, setEventos] = useState<EventoConFoto[]>(iniciales);
  const [errorLista, setErrorLista] = useState<string | undefined>(error);
  const [recargando, setRecargando] = useState(false);
  // null hasta el primer minuto: el servidor ya dejo fuera los terminados, y
  // sin la hora en el primer render el HTML del servidor y el del cliente
  // coinciden.
  const [ahora, setAhora] = useState<Date | null>(null);
  const [formAbierto, setFormAbierto] = useState(false);
  const [editando, setEditando] = useState<EventoConFoto | null>(null);
  const [porCancelar, setPorCancelar] = useState<EventoConFoto | null>(null);
  const [cancelando, setCancelando] = useState(false);
  const [asistentesAbierto, setAsistentesAbierto] = useState(false);
  const [asistentesDe, setAsistentesDe] = useState<EventoConFoto | null>(null);
  // Solo vale la respuesta del ultimo pedido: dos recargas seguidas pueden
  // contestar en desorden.
  const pedidoRef = useRef(0);

  useEffect(() => {
    const intervalo = setInterval(() => setAhora(new Date()), REFRESCO_MS);
    return () => clearInterval(intervalo);
  }, []);

  /** Como en InvitarSeccion: si falla, la lista que habia se queda con el motivo encima, y avisa quien llama. */
  const recargar = useCallback(async (): Promise<string | undefined> => {
    const pedido = ++pedidoRef.current;
    setRecargando(true);
    let r: Awaited<ReturnType<typeof cargarEventos>>;
    try {
      r = await cargarEventos(communityId, false);
    } catch (error) {
      r = { error: avisoDeCorte(error, MENSAJE_LISTA_SIN_CONEXION) };
    }
    if (pedido !== pedidoRef.current) return undefined;
    setRecargando(false);
    if ("error" in r) {
      setErrorLista(r.error);
      return r.error;
    }
    setErrorLista(undefined);
    setEventos(r.data);
    setAhora(new Date());
    return undefined;
  }, [communityId]);

  /** Despues de una accion que fallo se usa recargar: de ese fallo ya se aviso. */
  const recargarYAvisar = useCallback(async (): Promise<void> => {
    const fallo = await recargar();
    if (fallo) avisarError(fallo);
  }, [recargar]);

  const cerrarFormulario = useCallback(() => setFormAbierto(false), []);
  const cerrarAsistentes = useCallback(() => setAsistentesAbierto(false), []);
  const alGuardar = useCallback(() => {
    void recargarYAvisar();
    onCambio?.();
  }, [recargarYAvisar, onCambio]);

  function abrirFormulario(evento: EventoConFoto | null) {
    setEditando(evento);
    setFormAbierto(true);
  }

  function abrirAsistentes(evento: EventoConFoto) {
    setAsistentesDe(evento);
    setAsistentesAbierto(true);
  }

  async function cancelar() {
    if (!porCancelar || cancelando) return;
    const objetivo = porCancelar;
    setCancelando(true);
    try {
      const r = await cancelarEvento(objetivo.id);
      if ("error" in r) {
        toast.error(r.error);
        return;
      }
      setPorCancelar(null);
      // En local: no hace falta volver a pedir la lista para ponerle "Cancelado".
      const ahoraIso = new Date().toISOString();
      setEventos((lista) =>
        lista.map((e) => (e.id === objetivo.id ? { ...e, cancelado_at: e.cancelado_at ?? ahoraIso } : e)),
      );
      onCambio?.();
      toast.success("Evento cancelado");
    } catch (error) {
      // No se sabe si se cancelo: la lista dira la verdad, y cancelar otra vez no falla.
      avisarError(avisoDeCorte(error, MENSAJE_SE_PUEDE_REPETIR));
      void recargar();
      onCambio?.();
    } finally {
      setCancelando(false);
    }
  }

  const proximos = ahora ? eventos.filter((e) => !estadoDelEvento(e, ahora).terminado) : eventos;

  return (
    <div className="space-y-4">
      <button
        type="button"
        onClick={() => abrirFormulario(null)}
        data-interaccion-control="crear_evento"
        className="inline-flex h-11 w-full items-center justify-center gap-1.5 rounded-full bg-[color:var(--fg)] px-4 text-[13px] font-semibold text-[color:var(--bg)] transition-opacity disabled:opacity-40"
      >
        <Plus className="h-4 w-4" aria-hidden="true" />
        Crear evento
      </button>

      {errorLista && (
        <p className="rounded-2xl bg-[color:var(--card-2)] px-4 py-3 text-xs text-[color:var(--fg-muted)] shadow-[inset_0_0_0_1px_var(--border)]">
          {errorLista}{" "}
          <button
            type="button"
            onClick={() => void recargarYAvisar()}
            disabled={recargando}
            className="font-semibold text-brand-texto hover:underline disabled:opacity-50"
          >
            Reintentar
          </button>
        </p>
      )}
      {errorLista && <BotonActualizar mensaje={errorLista} />}

      {proximos.length === 0 && !errorLista ? (
        <p className="px-1 text-xs text-[color:var(--fg-muted)]">Aún no hay eventos próximos. Crea el primero arriba.</p>
      ) : (
        <ul className="space-y-4">
          {proximos.map((evento) => (
            <li key={evento.id} className="space-y-2">
              <EventoTarjeta evento={evento} communityId={communityId} compacta />
              <div className="flex flex-wrap gap-2">
                {!esCancelado(evento) && (
                  <>
                    <button
                      type="button"
                      onClick={() => abrirFormulario(evento)}
                      aria-label={`Editar ${evento.titulo}`}
                      data-interaccion-control="editar_evento"
                      className={CLASE_BOTON}
                    >
                      <Pencil className="h-4 w-4" aria-hidden="true" />
                      Editar
                    </button>
                    <button
                      type="button"
                      onClick={() => setPorCancelar(evento)}
                      aria-label={`Cancelar ${evento.titulo}`}
                      data-interaccion-control="cancelar_evento"
                      className={cn(CLASE_BOTON, "text-[color:var(--danger,#dc2626)]")}
                    >
                      <Ban className="h-4 w-4" aria-hidden="true" />
                      Cancelar
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => abrirAsistentes(evento)}
                  aria-label={`Asistentes de ${evento.titulo}`}
                  data-interaccion-control="ver_asistentes_evento"
                  className={CLASE_BOTON}
                >
                  <Users className="h-4 w-4" aria-hidden="true" />
                  Asistentes
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <EventoFormSheet
        communityId={communityId}
        miUserId={miUserId}
        evento={editando}
        open={formAbierto}
        onClose={cerrarFormulario}
        onGuardado={alGuardar}
      />

      <AsistentesSheet evento={asistentesDe} open={asistentesAbierto} onClose={cerrarAsistentes} />

      <ConfirmarDialog
        open={porCancelar !== null}
        onOpenChange={(abierto) => {
          if (!abierto) setPorCancelar(null);
        }}
        titulo="Cancelar evento"
        cuerpo="Avisaremos a quienes marcaron Asistiré."
        confirmar="Cancelar evento"
        cancelar="Volver"
        peligroso
        pendiente={cancelando}
        onConfirmar={() => void cancelar()}
      />
    </div>
  );
}
