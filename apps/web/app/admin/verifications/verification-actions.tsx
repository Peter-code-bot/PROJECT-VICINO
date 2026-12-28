"use client";

import { useEffect, useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { RotateCcw } from "lucide-react";
import type { FotosMostradas } from "@vicino/shared";
import { BotonActualizar } from "@/components/shared/boton-actualizar";
import { sinLanzar } from "@/lib/sin-lanzar";
import { approveVerification, rejectVerification } from "./actions";

/** Por que todavia no se puede aprobar y, si sirve de algo, como volver a intentarlo. */
export interface LoQueFalta {
  readonly motivo: string;
  readonly reintentar?: () => void;
}

/**
 * `fotos` es lo que ensena la tarjeta: la ruta y la version de cada foto, el tipo de
 * documento y la universidad. Con `falta` no se puede aprobar; rechazar se puede siempre.
 */
export function VerificationActions({
  id,
  userId,
  fotos,
  falta,
}: {
  id: string;
  userId: string;
  fotos: FotosMostradas;
  falta: LoQueFalta | null;
}) {
  // La decision va con lo que la tarjeta enseno al abrirse. Decidir otra tarjeta
  // refresca toda la cola: si con eso los datos ya son otros, la base lo dice y
  // hay que recargar para verlos.
  const [mostradas] = useState(fotos);
  const [pending, startTransition] = useTransition();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [showReject, setShowReject] = useState(false);
  // El lector de pantalla no lee la carga de cada tarjeta de la cola: solo la de
  // aquella en la que alguien ya quiso aprobar o reintentar.
  const [avisar, setAvisar] = useState(false);
  const motivoRef = useRef<HTMLParagraphElement>(null);
  const idMotivo = useId();
  const router = useRouter();

  // «Reintentar» se va cuando ya se ven las tres: si tenia el foco, lo recoge el
  // texto que lo dice.
  const seVen = falta === null;
  useEffect(() => {
    if (avisar && seVen && document.activeElement === document.body) motivoRef.current?.focus({ preventScroll: true });
  }, [avisar, seVen]);

  function run<R extends { error?: string; success?: boolean }>(
    fn: () => Promise<R>,
    successMsg: string,
    onSuccess?: () => void,
  ) {
    if (busy || pending) return;
    setBusy(true);
    setError("");
    startTransition(async () => {
      const res = await sinLanzar(fn());
      setBusy(false);
      if (res.error) {
        // En la tarjeta y no en un aviso que se va: casi siempre hay que recargar.
        setError(res.error);
        return;
      }
      toast.success(successMsg);
      onSuccess?.();
      router.refresh();
    });
  }

  function handleApprove() {
    if (falta) {
      setAvisar(true);
      motivoRef.current?.focus();
      return;
    }
    run(() => approveVerification(id, userId, mostradas), "Verificación aprobada");
  }

  function handleReject() {
    run(
      () => rejectVerification(id, note, mostradas),
      "Verificación rechazada",
      () => setShowReject(false),
    );
  }

  const loading = busy || pending;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {/* aria-disabled y no disabled: asi se llega con el teclado y se oye por que. */}
        <button
          type="button"
          onClick={handleApprove}
          disabled={loading}
          aria-disabled={falta ? true : undefined}
          aria-describedby={falta ? idMotivo : undefined}
          className="min-h-11 rounded-md bg-green-600 text-white px-3 py-1.5 text-xs font-medium hover:bg-green-700 disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
        >
          Aprobar
        </button>
        <button
          type="button"
          onClick={() => setShowReject(!showReject)}
          disabled={loading}
          className="min-h-11 rounded-md border px-3 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-50"
        >
          Rechazar
        </button>
      </div>
      {showReject && (
        <div className="flex gap-2">
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Motivo del rechazo..."
            className="min-h-11 flex-1 rounded-md border bg-background px-2 py-1.5 text-xs"
          />
          <button
            type="button"
            onClick={handleReject}
            disabled={loading}
            className="min-h-11 rounded-md bg-red-600 text-white px-3 py-1.5 text-xs disabled:opacity-50"
          >
            Confirmar rechazo
          </button>
        </div>
      )}
      {/* Debajo de los botones: al quitarse no los mueve de sitio. */}
      <p ref={motivoRef} id={idMotivo} tabIndex={-1} aria-live={avisar ? "polite" : "off"} className="text-xs text-muted-foreground">
        {falta ? falta.motivo : avisar ? "Ya se ven las tres imágenes." : ""}
      </p>
      {falta?.reintentar && (
        <button
          type="button"
          onClick={() => {
            setAvisar(true);
            falta.reintentar?.();
          }}
          aria-describedby={idMotivo}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium"
        >
          <RotateCcw className="h-4 w-4" aria-hidden="true" />
          Reintentar
        </button>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
      <BotonActualizar mensaje={error || (falta?.motivo ?? "")} />
    </div>
  );
}
