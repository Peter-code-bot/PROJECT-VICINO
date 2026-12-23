"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import type { FotosMostradas } from "@vicino/shared";
import { BotonActualizar } from "@/components/shared/boton-actualizar";
import { sinLanzar } from "@/lib/sin-lanzar";
import { approveVerification, rejectVerification } from "./actions";

/** `fotos` son las que ensena la tarjeta: la ruta y la version de cada una. */
export function VerificationActions({
  id,
  userId,
  fotos,
}: {
  id: string;
  userId: string;
  fotos: FotosMostradas;
}) {
  // La decision va con las fotos que la tarjeta enseno al abrirse. Decidir otra
  // tarjeta refresca toda la cola: si con eso estas ya son otras, la base lo
  // dice y hay que recargar para verlas.
  const [mostradas] = useState(fotos);
  const [pending, startTransition] = useTransition();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [showReject, setShowReject] = useState(false);
  const router = useRouter();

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
        <button
          onClick={handleApprove}
          disabled={loading}
          className="rounded-md bg-green-600 text-white px-3 py-1.5 text-xs font-medium hover:bg-green-700 disabled:opacity-50"
        >
          Aprobar
        </button>
        <button
          onClick={() => setShowReject(!showReject)}
          disabled={loading}
          className="rounded-md border px-3 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-50"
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
            className="flex-1 rounded-md border bg-background px-2 py-1.5 text-xs"
          />
          <button
            onClick={handleReject}
            disabled={loading}
            className="rounded-md bg-red-600 text-white px-3 py-1.5 text-xs disabled:opacity-50"
          >
            Confirmar rechazo
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
      <BotonActualizar mensaje={error} />
    </div>
  );
}
