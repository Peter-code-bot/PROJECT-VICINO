"use client";

import { useMemo, useRef, useState } from "react";
import { CheckCircle2, Loader2 } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { crearClientePagos } from "@/lib/pagos/cliente";
import { mensajePagos } from "@/lib/pagos/errores";
import type { EstadoOrden } from "@/lib/pagos/tipos";
import { cn } from "@/lib/utils";

const control =
  "inline-flex min-h-12 items-center justify-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold " +
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:opacity-50";

function intentosRestantes(datos: Record<string, unknown> | undefined): number | null {
  const valor = datos?.intentosRestantes;
  return typeof valor === "number" && Number.isInteger(valor) && valor >= 0 ? valor : null;
}

/**
 * El vendedor teclea el codigo del comprador. "Cobrado" sale solo de la
 * respuesta de `pagos-entrega` con `estado === 'cobrada'` (el proveedor ya
 * confirmo la captura); cualquier otra cosa deja el aviso de no entregar.
 */
export function TeclearCodigo({ ordenId, onCambio }: { ordenId: string; onCambio: () => void }) {
  const cliente = useMemo(() => crearClientePagos(createClient()), []);
  const [abierto, setAbierto] = useState(false);
  const [codigo, setCodigo] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [resultado, setResultado] = useState<EstadoOrden | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [restantes, setRestantes] = useState<number | null>(null);
  const enCurso = useRef(false);

  async function enviar(evento: React.FormEvent) {
    evento.preventDefault();
    if (enCurso.current) return;
    if (!/^\d{6}$/.test(codigo)) {
      setError(mensajePagos("codigo_invalido"));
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
      setError(mensajePagos(respuesta.error));
      if (respuesta.error === "codigo_incorrecto") setRestantes(intentosRestantes(respuesta.datos));
      setCodigo("");
      onCambio();
      return;
    }
    setCodigo("");
    setResultado(respuesta.datos.estado);
    onCambio();
  }

  if (resultado === "cobrada") {
    return (
      <p role="status" className="flex items-center justify-center gap-2 rounded-xl bg-brand-tint p-3 font-display text-lg font-semibold text-brand-texto">
        <CheckCircle2 size={22} aria-hidden />
        Cobrado
      </p>
    );
  }

  return (
    <div className="space-y-2">
      <p className="rounded-lg bg-card-2 p-2 text-sm font-semibold text-fg">No entregues hasta ver Cobrado.</p>
      {resultado === "captura_pendiente" && <p role="status" className="text-sm text-fg-muted">Cobrando… Espera la confirmación antes de entregar.</p>}
      {resultado === "captura_fallida" && <p role="status" className="text-sm text-danger">No se pudo cobrar. No entregues el producto; revisamos el pago.</p>}
      {resultado === null && !abierto && (
        <button type="button" onClick={() => setAbierto(true)} className={cn(control, "w-full bg-brand text-white")}>
          Teclear código
        </button>
      )}
      {resultado === null && abierto && (
        <form onSubmit={enviar} className="space-y-2">
          <label className="block text-sm">
            Código del comprador (6 dígitos)
            <input
              data-sentry-block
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
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      {restantes !== null && <p className="text-sm text-fg-muted">Intentos restantes: {restantes}.</p>}
    </div>
  );
}
