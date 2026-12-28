"use client";

import { useMemo, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { crearClientePagos } from "@/lib/pagos/cliente";
import { mensajeParaQuienVende } from "@/lib/pagos/errores";
import type { EstadoOrden } from "@/lib/pagos/tipos";
import { cn } from "@/lib/utils";

const control =
  "inline-flex min-h-12 items-center justify-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold " +
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:opacity-50";

/** Fuera del componente para que React la llame solo cuando el aviso aparece, no en cada tecla. */
function traerALaVista(aviso: HTMLElement | null) {
  aviso?.scrollIntoView({ block: "nearest" });
}

function intentosRestantes(datos: Record<string, unknown> | undefined): number | null {
  const valor = datos?.intentosRestantes;
  return typeof valor === "number" && Number.isInteger(valor) && valor >= 0 ? valor : null;
}

/**
 * El vendedor teclea el codigo del comprador. Lo que responde `pagos-entrega`
 * sube con `alContestar`, y un rechazo con `onCambio`: la tarjeta de la orden es
 * la que dice como quedo.
 */
export function TeclearCodigo({ ordenId, alContestar, onCambio }: {
  ordenId: string;
  alContestar: (estado: EstadoOrden) => void;
  onCambio: (rechazo?: string) => void;
}) {
  const cliente = useMemo(() => crearClientePagos(createClient()), []);
  const [abierto, setAbierto] = useState(false);
  const [codigo, setCodigo] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [restantes, setRestantes] = useState<number | null>(null);
  const enCurso = useRef(false);

  async function enviar(evento: React.FormEvent) {
    evento.preventDefault();
    if (enCurso.current) return;
    if (!/^\d{6}$/.test(codigo)) {
      setError(mensajeParaQuienVende("codigo_invalido"));
      return;
    }
    enCurso.current = true;
    setEnviando(true);
    setError(null);
    setRestantes(null);
    const respuesta = await cliente.entregar(ordenId, codigo);
    enCurso.current = false;
    setEnviando(false);
    if (!respuesta.ok) {
      setError(mensajeParaQuienVende(respuesta.error, respuesta.datos));
      if (respuesta.error === "codigo_incorrecto") setRestantes(intentosRestantes(respuesta.datos));
      setCodigo("");
      onCambio(respuesta.error);
      return;
    }
    alContestar(respuesta.datos.estado);
    onCambio();
  }

  return (
    <div className="space-y-2">
      <p className="rounded-lg bg-card-2 p-2 text-sm font-semibold text-fg">No entregues hasta ver Cobrado.</p>
      {!abierto && (
        <button type="button" onClick={() => setAbierto(true)} className={cn(control, "w-full bg-brand text-white")}>
          Teclear código
        </button>
      )}
      {abierto && (
        <form onSubmit={enviar} className="space-y-2">
          <label className="block text-sm">
            Código del comprador (6 dígitos)
            <input
              data-sentry-block
              autoFocus
              value={codigo}
              onChange={(e) => setCodigo(e.target.value.replace(/\D/g, "").slice(0, 6))}
              inputMode="numeric"
              autoComplete="off"
              pattern="\d{6}"
              maxLength={6}
              required
              disabled={enviando}
              className="mt-1 min-h-12 w-full rounded-lg border border-border bg-card px-3 text-center font-display text-2xl tracking-[0.3em] tabular-nums"
            />
          </label>
          <button type="submit" disabled={enviando || codigo.length !== 6} className={cn(control, "w-full bg-brand text-white")}>
            {enviando && <Loader2 size={16} aria-hidden className="animate-spin" />}
            Cobrar
          </button>
        </form>
      )}
      {error && (
        <div ref={traerALaVista} role="alert" className="space-y-1 text-sm">
          <p className="text-danger">{error}</p>
          {restantes !== null && <p className="text-fg-muted">Intentos restantes: {restantes}.</p>}
        </div>
      )}
    </div>
  );
}
