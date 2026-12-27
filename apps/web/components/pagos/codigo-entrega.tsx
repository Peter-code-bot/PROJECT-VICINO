"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { KeyRound, Loader2, ShieldAlert } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { crearClientePagos } from "@/lib/pagos/cliente";
import { mensajePagos } from "@/lib/pagos/errores";
import type { CodigoRevelado } from "@/lib/pagos/tipos";
import { cn } from "@/lib/utils";

const control =
  "inline-flex min-h-12 items-center justify-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold " +
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:opacity-50";

const VIGENCIA_MS = 60 * 60 * 1000;

/**
 * Hasta cuando mostrar el codigo. Manda `vence_at` de la base, pero si el reloj
 * del telefono esta tan desfasado que eso queda en el pasado o a mas de 60
 * minutos, se cuentan 60 minutos desde que llego: un codigo que se esconde al
 * instante en plena entrega es peor que una cuenta atras aproximada.
 */
function limiteLocal(venceAt: string, recibido: number): number {
  const vence = Date.parse(venceAt);
  if (!Number.isFinite(vence) || vence <= recibido || vence - recibido > VIGENCIA_MS) return recibido + VIGENCIA_MS;
  return vence;
}

function cuentaAtras(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const minutos = Math.floor(total / 60);
  const segundos = total % 60;
  return `${minutos}:${segundos.toString().padStart(2, "0")}`;
}

/**
 * El codigo del comprador. No existe hasta que toca "Ya estoy con el vendedor";
 * vive solo en el estado de este componente (nunca en almacenamiento, logs ni
 * Sentry: `data-sentry-block` lo saca tambien de Replay). De aqui solo sale, con
 * `alPedirlo`, hasta cuando sirve: desde ese momento le pueden cobrar.
 */
export function CodigoEntrega({ ordenId, alPedirlo, onCambio }: {
  ordenId: string;
  alPedirlo: (hasta: number) => void;
  onCambio: () => void;
}) {
  const cliente = useMemo(() => crearClientePagos(createClient()), []);
  const [codigo, setCodigo] = useState<{ datos: CodigoRevelado; limite: number } | null>(null);
  const [ahora, setAhora] = useState(() => Date.now());
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const enCurso = useRef(false);

  useEffect(() => {
    if (!codigo) return;
    const intervalo = setInterval(() => setAhora(Date.now()), 1000);
    return () => clearInterval(intervalo);
  }, [codigo]);

  async function revelar() {
    if (enCurso.current) return;
    enCurso.current = true;
    setCargando(true);
    setError(null);
    const resultado = await cliente.revelarCodigo(ordenId);
    enCurso.current = false;
    setCargando(false);
    if (!resultado.ok) {
      setCodigo(null);
      setError(mensajePagos(resultado.error));
      onCambio();
      return;
    }
    const recibido = Date.now();
    const limite = limiteLocal(resultado.datos.vence_at, recibido);
    setAhora(recibido);
    setCodigo({ datos: resultado.datos, limite });
    alPedirlo(limite);
  }

  const restante = codigo ? codigo.limite - ahora : 0;
  const vigente = codigo !== null && restante > 0;

  return (
    <div className="space-y-2">
      {vigente ? (
        <div className="space-y-2 rounded-xl border border-border bg-card p-3 text-center">
          <p className="text-sm text-fg-muted">Revisa el producto y, si está bien, dale este código al vendedor. Llévatelo cuando diga Cobrado.</p>
          <p
            data-sentry-block
            aria-label={`Código de entrega: ${codigo.datos.codigo.split("").join(" ")}`}
            className="font-display text-4xl font-semibold tracking-[0.3em] tabular-nums text-fg"
          >
            {codigo.datos.codigo}
          </p>
          <p className="text-sm text-fg-muted" aria-live="off">
            Vence en <span className="tabular-nums">{cuentaAtras(restante)}</span>
          </p>
          <p className="flex items-start gap-2 rounded-lg bg-card-2 p-2 text-left text-sm font-medium text-danger">
            <ShieldAlert size={18} aria-hidden className="mt-0.5 shrink-0" />
            Nunca lo envíes por mensaje. Quien te lo pida por chat te quiere estafar.
          </p>
          <button type="button" onClick={() => setCodigo(null)} className={cn(control, "w-full border border-border bg-card-2")}>
            Ocultar código
          </button>
        </div>
      ) : (
        <>
          <button type="button" onClick={() => void revelar()} disabled={cargando} className={cn(control, "w-full bg-brand text-white")}>
            {cargando ? <Loader2 size={16} aria-hidden className="animate-spin" /> : <KeyRound size={16} aria-hidden />}
            Ya estoy con el vendedor
          </button>
          <p className="text-xs text-fg-muted">
            {codigo ? "El código venció. Toca el botón para generar uno nuevo." : "Tócalo solo cuando estés frente al vendedor: genera un código que dura 60 minutos."}
          </p>
        </>
      )}
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    </div>
  );
}
