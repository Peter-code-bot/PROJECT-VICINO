"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { sinLanzar } from "@/lib/sin-lanzar";
import { markAuthorityNotified } from "../actions";

interface CriticalReportFormProps {
  criticalReportId: string;
}

export function CriticalReportForm({ criticalReportId }: CriticalReportFormProps) {
  const [reference, setReference] = useState("");
  const [notes, setNotes] = useState("");
  const [clave, setClave] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const router = useRouter();

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!reference.trim() || !clave || pending) return;
    setError(null);

    startTransition(async () => {
      const res = await sinLanzar(
        markAuthorityNotified(criticalReportId, reference.trim(), notes.trim() || undefined, clave),
      );
      if (res.error) {
        setError(res.error);
        toast.error(res.error);
        // Otra persona del equipo la registró: al refrescar sale de las pendientes.
        if ("yaResuelto" in res) router.refresh();
      } else {
        setClave("");
        toast.success("Marcado como denunciado");
        router.refresh();
      }
    });
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-2 rounded-md bg-muted/40 p-3">
      <p className="text-xs font-medium">Marcar denuncia presentada</p>
      <div className="grid grid-cols-1 gap-2">
        <input
          type="text"
          value={reference}
          onChange={(e) => setReference(e.target.value)}
          required
          aria-label="Folio o expediente"
          placeholder="Folio / expediente *"
          className="rounded-md border border-border bg-background px-3 py-1.5 text-sm"
        />
        <textarea
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          rows={2}
          aria-label="Notas de la denuncia"
          placeholder="Notas (opcional): autoridad, contacto, etc."
          className="rounded-md border border-border bg-background px-3 py-1.5 text-sm"
        />
        <input
          type="password"
          value={clave}
          onChange={(e) => setClave(e.target.value)}
          required
          autoComplete="off"
          aria-label="Clave de seguridad del panel"
          placeholder="Clave de seguridad del panel *"
          className="rounded-md border border-border bg-background px-3 py-1.5 text-sm"
        />
      </div>
      {error && (
        <p role="alert" className="text-xs text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
      <div className="flex justify-end">
        <button
          type="submit"
          disabled={!reference.trim() || !clave || pending}
          className="text-xs px-3 py-1.5 rounded-md bg-red-600 text-white font-medium hover:bg-red-700 disabled:opacity-50"
        >
          {pending ? "Guardando..." : "Marcar como denunciado"}
        </button>
      </div>
    </form>
  );
}
