"use client";

/**
 * Las etiquetas y el recordatorio de un cliente, para quien vende. El boton va
 * en la fila de «Historial»; la hoja los cambia. El cliente no los ve.
 */
import { useId, useState } from "react";
import { BellRing, Plus, Tag, X } from "lucide-react";
import { BottomSheet } from "@/components/product/bottom-sheet";
import { Button } from "@/components/ui/button";
import type { FichaDelChat } from "@/hooks/use-ficha-de-cliente";
import {
  MAX_ETIQUETAS,
  MAX_LARGO_ETIQUETA,
  MAX_RECORDAR_QUE,
  alas9,
  conEtiqueta,
  etiquetasSugeridas,
  paraCampo,
  type FichaDeCliente,
} from "@/lib/chat/ficha-de-cliente";

const CAMPO =
  "w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-fg outline-none focus-visible:border-brand";
const CHIP = "inline-flex min-h-9 items-center gap-1 rounded-full border border-border px-3 text-xs font-semibold text-fg";
const PLAZOS = [["Mañana", 1], ["En 3 días", 3], ["En una semana", 7]] as const;

export function BotonDeFicha({ ficha }: { ficha: FichaDelChat }) {
  const { etiquetas, recordarEl } = ficha.ficha;
  const texto = etiquetas.length === 0 ? "Etiquetas" : etiquetas.length === 1 ? etiquetas[0] : `${etiquetas[0]} +${etiquetas.length - 1}`;
  return (
    <button
      type="button"
      onClick={ficha.abrir}
      aria-haspopup="dialog"
      aria-label={etiquetas.length > 0 ? `Etiquetas de este cliente: ${etiquetas.join(", ")}` : "Etiquetas de este cliente"}
      className="inline-flex min-h-12 min-w-0 items-center gap-1.5 rounded-lg px-2.5 text-sm font-medium text-fg-muted transition-colors hover:bg-muted hover:text-fg"
    >
      <Tag className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span className="truncate">{texto}</span>
      {recordarEl && <BellRing className="h-3.5 w-3.5 shrink-0" aria-label="Con recordatorio" />}
    </button>
  );
}

export function HojaDeFicha({ ficha, nombre }: { ficha: FichaDelChat; nombre: string }) {
  return (
    <BottomSheet open={ficha.abierta} onClose={ficha.cerrar} title={`Etiquetas de ${nombre}`} className="md:mx-auto md:max-w-lg">
      {ficha.lista ? (
        <Formulario ficha={ficha} />
      ) : (
        <div className="space-y-3">
          <p role="status" className="text-sm text-[color:var(--fg-muted)]">{ficha.error || "Cargando…"}</p>
          {ficha.error && <Button variant="secondary" size="sm" onClick={() => void ficha.cargar()}>Reintentar</Button>}
        </div>
      )}
    </BottomSheet>
  );
}

function Formulario({ ficha }: { ficha: FichaDelChat }) {
  const id = useId();
  const [borrador, setBorrador] = useState<FichaDeCliente>(ficha.ficha);
  // Al guardar puede resultar que ya habia cambiado en otro telefono: se enseña lo nuevo, que es lo que hay que revisar.
  const [leida, setLeida] = useState(ficha.ficha);
  if (leida !== ficha.ficha) {
    setLeida(ficha.ficha);
    setBorrador(ficha.ficha);
  }
  const [nueva, setNueva] = useState("");
  const [aviso, setAviso] = useState("");
  const { etiquetas, recordarEl, recordarQue } = borrador;
  const sugeridas = etiquetasSugeridas(ficha.usadas, etiquetas).slice(0, 8);
  const lleno = etiquetas.length >= MAX_ETIQUETAS;
  const agregar = (texto: string) => setBorrador((b) => ({ ...b, etiquetas: conEtiqueta(b.etiquetas, texto) }));

  async function guardar() {
    // Lo que quedo escrito sin tocar «Agregar» tambien cuenta.
    const lista = { ...borrador, etiquetas: conEtiqueta(etiquetas, nueva) };
    if (lista.recordarEl && new Date(lista.recordarEl) <= new Date()) {
      setAviso("Elige una fecha y hora que todavía no pase.");
      return;
    }
    setAviso("");
    if (await ficha.guardar(lista)) ficha.cerrar();
  }

  return (
    <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); void guardar(); }}>
      <p className="text-xs text-[color:var(--fg-muted)]">Solo tú las ves. Esta persona no se entera.</p>

      <fieldset disabled={ficha.guardando} className="min-w-0 space-y-2">
        <legend className="mb-2 text-xs font-semibold text-fg">Etiquetas</legend>
        {etiquetas.length > 0 && (
          <ul className="flex flex-wrap gap-2">
            {etiquetas.map((e) => (
              <li key={e}>
                <button type="button" className={CHIP} aria-label={`Quitar «${e}»`}
                  onClick={() => setBorrador((b) => ({ ...b, etiquetas: b.etiquetas.filter((x) => x !== e) }))}>
                  {e} <X className="h-3 w-3" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}
        {lleno ? (
          <p className="text-xs text-[color:var(--fg-muted)]">Llegaste a {MAX_ETIQUETAS}. Quita una para poner otra.</p>
        ) : (
          <>
            <div className="flex gap-2">
              <input aria-label="Nueva etiqueta" value={nueva} maxLength={MAX_LARGO_ETIQUETA} placeholder="Mayoreo" autoComplete="off" className={CAMPO}
                onChange={(e) => setNueva(e.target.value)}
                // Enter agrega la etiqueta; no guarda la hoja a medias.
                onKeyDown={(e) => { if (e.key === "Enter" && nueva.trim()) { e.preventDefault(); agregar(nueva); setNueva(""); } }} />
              <Button type="button" variant="secondary" disabled={!nueva.trim()} onClick={() => { agregar(nueva); setNueva(""); }}>Agregar</Button>
            </div>
            {sugeridas.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {sugeridas.map((s) => (
                  <button key={s} type="button" className={`${CHIP} border-dashed`} aria-label={`Poner «${s}»`} onClick={() => agregar(s)}>
                    <Plus className="h-3 w-3" aria-hidden="true" /> {s}
                  </button>
                ))}
              </div>
            )}
          </>
        )}
      </fieldset>

      <fieldset disabled={ficha.guardando} className="min-w-0 space-y-2">
        <legend className="mb-2 text-xs font-semibold text-fg">Recordarme escribirle</legend>
        <div className="flex flex-wrap gap-2">
          {PLAZOS.map(([texto, dias]) => (
            <button key={texto} type="button" className={CHIP} onClick={() => setBorrador((b) => ({ ...b, recordarEl: alas9(dias).toISOString() }))}>{texto}</button>
          ))}
          {recordarEl && (
            <button type="button" className={CHIP} onClick={() => setBorrador((b) => ({ ...b, recordarEl: null, recordarQue: "" }))}>
              Quitar recordatorio
            </button>
          )}
        </div>
        <label htmlFor={`${id}-cuando`} className="sr-only">Fecha y hora</label>
        <input id={`${id}-cuando`} type="datetime-local" className={CAMPO} value={recordarEl ? paraCampo(recordarEl) : ""}
          onChange={(e) => {
            const fecha = new Date(e.target.value);
            setBorrador((b) => ({ ...b, recordarEl: Number.isNaN(fecha.getTime()) ? null : fecha.toISOString() }));
          }} />
        {recordarEl && (
          <input aria-label="Para qué" value={recordarQue} maxLength={MAX_RECORDAR_QUE} placeholder="Para qué (opcional)" className={CAMPO}
            onChange={(e) => setBorrador((b) => ({ ...b, recordarQue: e.target.value }))} />
        )}
        <p className="text-xs text-[color:var(--fg-muted)]">Te llega a la campana de avisos, no al teléfono.</p>
      </fieldset>

      {(aviso || ficha.error) && <p role="alert" className="text-xs text-danger">{aviso || ficha.error}</p>}
      <Button type="submit" className="w-full" loading={ficha.guardando}>Guardar</Button>
    </form>
  );
}
