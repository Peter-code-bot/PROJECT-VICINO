"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { quitarCuenta } from "@/lib/cuentas/boveda";

const CONFIRM_WORD = "ELIMINAR";

interface DeleteAccountSectionProps {
  /** Ultima fila del grupo de "Sesion" en /configuracion. */
  agrupado?: boolean;
  /** La cuenta que se borra: la ruta no toca otra si la sesion ya cambio. Al
   *  terminar sale de la boveda; las demas cuentas del telefono se quedan (la
   *  persona borro UNA cuenta, no el telefono). */
  userId: string;
  correo: string | null;
}

export function DeleteAccountSection({ agrupado = false, userId, correo }: DeleteAccountSectionProps) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [inputValue, setInputValue] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleDelete() {
    setLoading(true);
    setError(null);

    // Deletion runs through /api/account/delete -> Edge Function delete-account
    // (service-role key lives in Supabase Function secrets, never in Vercel).
    // The route re-validates the confirm word and the session, forwards the
    // caller's JWT, and signs the session out on success.
    try {
      const res = await fetch("/api/account/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmText: CONFIRM_WORD, userId }),
      });

      const data = (await res.json()) as { error?: string };

      if (!res.ok) {
        throw new Error(data.error ?? "No se pudo eliminar la cuenta.");
      }

      // La cuenta ya no existe: su refresh token guardado no vale para nada.
      quitarCuenta(userId);
      router.push("/cuenta-eliminada");
      router.refresh();
    } catch (err: unknown) {
      const message =
        err instanceof Error
          ? err.message
          : "Error desconocido al eliminar la cuenta.";
      setError(message);
      setLoading(false);
    }
  }

  if (confirming) {
    return (
      <div className={cn("rounded-xl bg-[rgba(255,59,48,0.08)] p-4 shadow-[inset_0_0_0_1px_rgba(255,59,48,0.25)]", agrupado && "m-2")}>
        <p className="mb-1 text-sm font-semibold text-[color:var(--fg)]">
          ¿Eliminar tu cuenta permanentemente?
        </p>
        <p className="mb-4 text-xs text-[color:var(--fg-muted)]">
          Esta acción es irreversible. Se borrarán tu perfil, publicaciones,
          chats, reseñas y todos tus datos.
        </p>
        {correo && (
          <p className="mb-4 text-xs text-[color:var(--fg-muted)]">
            Cuenta: <span className="break-all font-medium text-[color:var(--fg)]">{correo}</span>
          </p>
        )}
        <p className="mb-2 text-xs font-medium text-[color:var(--fg)]">
          Escribe{" "}
          <span className="font-mono font-bold text-[color:var(--danger)]">
            {CONFIRM_WORD}
          </span>{" "}
          para confirmar:
        </p>
        <input
          type="text"
          value={inputValue}
          onChange={(e) => setInputValue(e.target.value)}
          disabled={loading}
          placeholder={CONFIRM_WORD}
          className="mb-4 w-full rounded-lg bg-[color:var(--card-2)] px-3 py-2 text-sm font-mono text-[color:var(--fg)] shadow-[inset_0_0_0_1px_var(--border)] placeholder:text-[color:var(--fg-dim)] focus:outline-none focus:shadow-[inset_0_0_0_1px_rgba(255,59,48,0.45)] disabled:opacity-50"
          aria-label="Escribe ELIMINAR para confirmar"
        />
        {error && (
          <p className="mb-3 text-xs text-[color:var(--danger)]">
            {error}
          </p>
        )}
        <div className="flex flex-col-reverse sm:flex-row gap-2">
          <button
            onClick={handleDelete}
            disabled={loading || inputValue !== CONFIRM_WORD}
            aria-label="Confirmar eliminación de cuenta"
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-[color:var(--danger)] px-4 py-2.5 text-sm font-semibold text-white transition-[filter] hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-50 flex-1"
          >
            <Trash2 className="h-4 w-4 shrink-0" />
            {loading ? "Eliminando..." : "Eliminar"}
          </button>
          <button
            onClick={() => {
              setConfirming(false);
              setInputValue("");
              setError(null);
            }}
            disabled={loading}
            className="inline-flex items-center justify-center rounded-lg bg-[color:var(--card-2)] px-4 py-2.5 text-sm font-semibold text-[color:var(--fg)] shadow-[inset_0_0_0_1px_var(--border)] transition-colors hover:shadow-[inset_0_0_0_1px_var(--brand-tint-strong)] disabled:opacity-50 sm:flex-initial"
          >
            Cancelar
          </button>
        </div>
      </div>
    );
  }

  return (
    <button
      onClick={() => setConfirming(true)}
      aria-label="Eliminar mi cuenta"
      className={cn(
        "flex w-full items-center gap-3 px-4 py-3 text-sm font-medium text-[color:var(--danger)] transition-colors hover:bg-[color:var(--danger)]/10",
        !agrupado && "rounded-xl bg-[color:var(--sidebar-bg)]",
      )}
    >
      <Trash2 className="h-4 w-4 shrink-0" />
      Eliminar mi cuenta
    </button>
  );
}
