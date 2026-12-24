"use client";

/**
 * Lo que se ve de las respuestas rapidas (hooks/use-respuestas-rapidas.ts):
 * el boton de la caja, la lista que sale al escribir «/» y la hoja donde se
 * eligen, se crean y se cambian. Ninguna envia el mensaje.
 */
import { useId, useState } from "react";
import { ChevronRight, Loader2, Pencil, Plus, Zap } from "lucide-react";
import { BottomSheet } from "@/components/product/bottom-sheet";
import { BotonDeConfirmar } from "@/components/ui/boton-de-confirmar";
import { Button } from "@/components/ui/button";
import type { RespuestasDelChat } from "@/hooks/use-respuestas-rapidas";
import {
  MAX_NOMBRE,
  MAX_RESPUESTAS,
  MAX_TEXTO,
  type BorradorDeRespuesta,
  type RespuestaRapida,
} from "@/lib/chat/respuestas-rapidas";

const CAMPO =
  "w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-fg outline-none focus-visible:border-brand";

export function BotonDeRespuestas({ respuestas, disabled }: { respuestas: RespuestasDelChat; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={respuestas.abrir}
      disabled={disabled}
      aria-label="Respuestas rápidas"
      aria-haspopup="dialog"
      // Se toca en 44 px. A la derecha no crece: ese espacio ya es del boton de enviar.
      className="relative inline-flex h-9 w-9 shrink-0 items-center justify-center self-end rounded-full text-[color:var(--fg-muted)] transition-opacity after:absolute after:-inset-y-1 after:-left-2 after:right-0 after:content-[''] active:opacity-80 disabled:opacity-40"
    >
      <Zap className="h-[18px] w-[18px]" aria-hidden="true" />
    </button>
  );
}

/** La lista enseña cuatro: con las flechas, la marcada puede quedar fuera. Se mueve solo la lista; scrollIntoView puede mover tambien el chat. */
function traerALaVista(opcion: HTMLLIElement | null) {
  if (!opcion?.parentElement) return;
  const lista = opcion.parentElement;
  const abajo = opcion.offsetTop + opcion.offsetHeight - lista.clientHeight;
  lista.scrollTop = Math.min(Math.max(lista.scrollTop, abajo), opcion.offsetTop);
}

/** Las que salen encima de la caja al escribir «/». El foco se queda en la caja: Enter pone la marcada. */
export function SugerenciasDeRespuestas({ respuestas, id }: { respuestas: RespuestasDelChat; id: string }) {
  if (respuestas.noCargaron) return (
    <div role="alert" className="pointer-events-auto mx-3 flex items-center justify-between gap-2 rounded-xl border border-border bg-card pl-3 text-xs text-fg">
      <p className="min-w-0 py-2">{respuestas.error}</p>
      <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => void respuestas.cargar()}
        className="min-h-12 shrink-0 rounded-xl px-3 text-sm text-brand-texto focus-visible:outline-2 focus-visible:outline-primary">Reintentar</button>
    </div>
  );
  if (respuestas.sugeridas.length === 0) return null;
  return (
    <ul
      id={id}
      role="listbox"
      aria-label="Respuestas rápidas"
      className="pointer-events-auto relative mx-3 max-h-56 overflow-y-auto rounded-xl border border-border bg-card py-1"
    >
      {respuestas.sugeridas.map((r, i) => (
        <li
          key={r.id}
          ref={i === respuestas.indice ? traerALaVista : undefined}
          id={`${id}-${i}`}
          role="option"
          aria-selected={i === respuestas.indice}
          // Sin esto, tocar la lista le quita el foco a la caja y el teclado del telefono se baja.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => respuestas.insertar(r)}
          className="cursor-pointer px-3 py-2 aria-selected:bg-[color:var(--card-2)]"
        >
          <p className="truncate text-sm font-semibold text-fg">{r.nombre}</p>
          <p className="truncate text-xs text-[color:var(--fg-muted)]">{r.texto}</p>
        </li>
      ))}
    </ul>
  );
}

export function HojaDeRespuestas({ respuestas }: { respuestas: RespuestasDelChat }) {
  // null = la lista. La hoja se puede cerrar a media escritura: al volver, sigue ahi lo escrito.
  const [editando, setEditando] = useState<{ id: string | null; borrador: BorradorDeRespuesta } | null>(null);
  const { lista, error } = respuestas;
  const lleno = (lista?.length ?? 0) >= MAX_RESPUESTAS;
  // Si ya no esta en la lista, se borro en otro telefono: lo escrito se guarda como nueva.
  const id = lista?.some((r) => r.id === editando?.id) ? editando?.id ?? null : null;

  function volver() {
    respuestas.limpiarError();
    setEditando(null);
  }

  return (
    <BottomSheet
      key={respuestas.puestas}
      open={respuestas.abierta}
      onClose={respuestas.cerrar}
      title={!editando ? "Respuestas rápidas" : id ? "Cambiar respuesta" : "Nueva respuesta"}
      className="md:mx-auto md:max-w-lg"
    >
      {editando ? (
        <Formulario
          key={editando.id ?? "nueva"}
          respuestas={respuestas}
          id={id}
          borrador={editando.borrador}
          onCambio={(borrador) => setEditando({ id: editando.id, borrador })}
          onListo={volver}
        />
      ) : (
        <div className="space-y-3">
          <p className="text-xs text-[color:var(--fg-muted)]">
            Toca una para ponerla en tu mensaje; tú decides cuándo enviarla. También sale si escribes / y su nombre. Solo tú las ves.
          </p>
          {error && <p role="alert" className="text-xs text-danger">{error}</p>}
          {lista === null ? (
            respuestas.cargando ? (
              <p role="status" className="flex items-center gap-2 text-sm text-[color:var(--fg-muted)]">
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Cargando…
              </p>
            ) : (
              <Button variant="secondary" size="sm" onClick={() => void respuestas.cargar()}>Reintentar</Button>
            )
          ) : (
            <>
              {lista.length === 0 ? (
                <p className="text-sm text-fg">Aún no tienes ninguna. Guarda lo que más repites: tu horario, cómo entregas o cómo te pagan.</p>
              ) : (
                <ul className="divide-y divide-[color:var(--border)]">
                  {lista.map((r) => (
                    <Renglon key={r.id} respuesta={r} onPoner={() => respuestas.insertar(r)}
                      onCambiar={() => { respuestas.limpiarError(); setEditando({ id: r.id, borrador: { nombre: r.nombre, texto: r.texto } }); }} />
                  ))}
                </ul>
              )}
              <Button variant="secondary" className="w-full" disabled={lleno}
                onClick={() => { respuestas.limpiarError(); setEditando({ id: null, borrador: { nombre: "", texto: "" } }); }}>
                <Plus className="h-4 w-4" aria-hidden="true" /> Nueva respuesta
              </Button>
              {lleno && <p className="text-xs text-[color:var(--fg-muted)]">Llegaste a {MAX_RESPUESTAS}. Borra una para agregar otra.</p>}
            </>
          )}
        </div>
      )}
    </BottomSheet>
  );
}

function Renglon({ respuesta, onPoner, onCambiar }: { respuesta: RespuestaRapida; onPoner: () => void; onCambiar: () => void }) {
  return (
    <li className="flex items-center gap-1">
      <button type="button" onClick={onPoner} className="flex min-h-12 min-w-0 flex-1 items-center gap-2 py-2 text-left">
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold text-fg">{respuesta.nombre}</span>
          <span className="line-clamp-2 text-xs text-[color:var(--fg-muted)] [overflow-wrap:anywhere]">{respuesta.texto}</span>
        </span>
        <ChevronRight className="h-4 w-4 shrink-0 text-[color:var(--fg-muted)]" aria-hidden="true" />
      </button>
      <button type="button" onClick={onCambiar} aria-label={`Cambiar «${respuesta.nombre}»`}
        className="inline-flex h-12 w-10 shrink-0 items-center justify-center text-[color:var(--fg-muted)]">
        <Pencil className="h-4 w-4" aria-hidden="true" />
      </button>
    </li>
  );
}

function Formulario({ respuestas, id, borrador, onCambio, onListo }: {
  respuestas: RespuestasDelChat;
  id: string | null;
  borrador: BorradorDeRespuesta;
  onCambio: (borrador: BorradorDeRespuesta) => void;
  onListo: () => void;
}) {
  const campo = useId();
  const [confirmando, setConfirmando] = useState(false);
  const { ocupado, error } = respuestas;
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        void respuestas.guardar(borrador, id).then((ok) => { if (ok) onListo(); });
      }}
    >
      <div className="space-y-1.5">
        <label htmlFor={`${campo}-nombre`} className="text-xs font-semibold text-fg">Nombre</label>
        <input id={`${campo}-nombre`} value={borrador.nombre} maxLength={MAX_NOMBRE} disabled={ocupado} autoComplete="off"
          placeholder="Horario" className={CAMPO} onChange={(e) => onCambio({ ...borrador, nombre: e.target.value })} />
      </div>
      <div className="space-y-1.5">
        <label htmlFor={`${campo}-texto`} className="text-xs font-semibold text-fg">Texto</label>
        <textarea id={`${campo}-texto`} value={borrador.texto} maxLength={MAX_TEXTO} disabled={ocupado} rows={4}
          placeholder="Abrimos de lunes a sábado, de 9 a 6." className={`${CAMPO} resize-none`}
          onChange={(e) => onCambio({ ...borrador, texto: e.target.value })} />
        <p className="flex justify-between gap-3 text-xs text-[color:var(--fg-muted)]">
          <span>Se guarda en un solo renglón.</span>
          <span className="shrink-0">{borrador.texto.length} de {MAX_TEXTO}</span>
        </p>
      </div>
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
      {confirmando ? (
        <div className="space-y-2">
          <p className="text-sm text-fg">¿Borrar esta respuesta? No se puede recuperar.</p>
          <div className="flex gap-2">
            <Button type="button" variant="secondary" className="flex-1" disabled={ocupado} onClick={() => setConfirmando(false)}>No, dejarla</Button>
            <BotonDeConfirmar className="flex-1" loading={ocupado}
              onClick={() => { if (id) void respuestas.borrar(id).then((ok) => { if (ok) onListo(); }); }}>Sí, borrar</BotonDeConfirmar>
          </div>
        </div>
      ) : (
        <div className="flex gap-2">
          <Button type="button" variant="secondary" className="flex-1" disabled={ocupado} onClick={onListo}>Cancelar</Button>
          {id && <Button type="button" variant="secondary" className="flex-1" disabled={ocupado} onClick={() => setConfirmando(true)}>Borrar</Button>}
          <Button type="submit" className="flex-1" loading={ocupado}>Guardar</Button>
        </div>
      )}
    </form>
  );
}
