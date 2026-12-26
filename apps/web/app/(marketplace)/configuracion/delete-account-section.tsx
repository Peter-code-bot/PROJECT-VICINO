"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Trash2 } from "lucide-react";
import { ConfirmarIdentidad } from "@/components/auth/confirmar-identidad";
import type { Credencial, MetodosDeIdentidad } from "@/lib/auth/identidad-reciente";
import { cn } from "@/lib/utils";
import { quitarCuenta } from "@/lib/cuentas/boveda";
import { recordarQueSalioAqui } from "@/lib/auth/aviso-de-cierre";
import { limpiarAlSalir } from "@/lib/auth/limpiar-al-salir";
import { borrarPistasDeCuenta } from "@/lib/chat/pista-de-cuenta";

const CONFIRM_WORD = "ELIMINAR";

interface DeleteAccountSectionProps {
  /** Ultima fila del grupo de "Sesion" en /configuracion. */
  agrupado?: boolean;
  /** La cuenta que se borra. Al terminar sale de la boveda; las demas cuentas
   *  del telefono se quedan (la persona borro UNA cuenta, no el telefono). */
  userId: string;
  correo: string | null;
  /** La cuenta que se iba a borrar cuando la persona salio a identificarse con
   *  Google o con Apple (?eliminar=, ver rutaParaTerminarBaja). */
  pendiente?: string;
  pantalla?: string;
}

export function DeleteAccountSection({
  agrupado = false,
  userId,
  correo,
  pendiente,
  pantalla = "/configuracion",
}: DeleteAccountSectionProps) {
  const router = useRouter();
  const cajaRef = useRef<HTMLDivElement>(null);
  const volvioConOtra = pendiente !== undefined && pendiente !== userId;
  const [confirming, setConfirming] = useState(pendiente === userId);
  const [inputValue, setInputValue] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [metodos, setMetodos] = useState<MetodosDeIdentidad | null>(null);

  // Quien vuelve de identificarse aterriza arriba; esto queda al final.
  useEffect(() => {
    if (pendiente !== undefined) cajaRef.current?.scrollIntoView({ block: "center" });
  }, [pendiente]);

  // Deletion runs through /api/account/delete -> Edge Function delete-account
  // (service-role key lives in Supabase Function secrets, never in Vercel).
  // The route re-validates the confirm word and the session, checks who is
  // asking, and signs the session out on success. Devuelve el error, o null si
  // la cuenta se borro o si falta confirmar quien es (y entonces se pide).
  async function borrar(credencial: Credencial | null): Promise<string | null> {
    // La ruta cierra la sesión: para /login no se la cerró nadie más.
    recordarQueSalioAqui();
    try {
      const res = await fetch("/api/account/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmText: CONFIRM_WORD, userId, ...credencial }),
      });
      const data = (await res.json()) as { code?: string; error?: string; metodos?: MetodosDeIdentidad };

      if (!res.ok) {
        if (data.code === "identidad_requerida" && data.metodos && !credencial) {
          setMetodos(data.metodos);
          return null;
        }
        return data.error ?? "No se pudo eliminar la cuenta.";
      }

      // La cuenta ya no existe: su refresh token guardado no vale para nada.
      quitarCuenta(userId);
      borrarPistasDeCuenta(userId);
      limpiarAlSalir();
      router.push("/cuenta-eliminada");
      router.refresh();
      return null;
    } catch {
      return "No pudimos conectar. Revisa tu conexión e inténtalo de nuevo.";
    }
  }

  async function handleDelete() {
    setLoading(true);
    setError(null);
    const fallo = await borrar(null);
    if (fallo === null) return;
    setError(fallo);
    setLoading(false);
  }

  /** Vuelve al campo de ELIMINAR, vacio. */
  function pedirPalabra(): void {
    setMetodos(null);
    setInputValue("");
    setError(null);
    setLoading(false);
  }

  function cancelar(): void {
    pedirPalabra();
    setConfirming(false);
  }

  const caja = cn("rounded-xl bg-[rgba(255,59,48,0.08)] p-4 shadow-[inset_0_0_0_1px_rgba(255,59,48,0.25)]", agrupado && "m-2");

  if (confirming && metodos) {
    return (
      <div className={caja}>
        <ConfirmarIdentidad
          userId={userId}
          metodos={metodos}
          pantalla={pantalla}
          onConfirmar={borrar}
          onSalir={pedirPalabra}
          onCancelar={cancelar}
        />
      </div>
    );
  }

  if (confirming) {
    return (
      <div ref={cajaRef} className={caja}>
        <p className="mb-1 text-sm font-semibold text-[color:var(--fg)]">
          ¿Eliminar tu cuenta permanentemente?
        </p>
        <p className="mb-4 text-xs text-[color:var(--fg-muted)]">
          Esta acción es irreversible. Se borrarán tu perfil, publicaciones,
          chats y reseñas. Algunos datos se conservan sin tu nombre:{" "}
          <Link href="/eliminar-cuenta" className="underline underline-offset-2">ver cuáles</Link>.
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
          <p role="alert" className="mb-3 text-xs text-[color:var(--danger)]">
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
            onClick={cancelar}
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
    <div ref={cajaRef}>
      {volvioConOtra && (
        <p role="alert" className="px-4 pt-3 text-xs text-[color:var(--fg)]">
          Entraste con otra cuenta
          {correo && <> (<span className="break-all font-medium">{correo}</span>)</>}. No se borró
          nada. Para borrar la anterior, vuelve a entrar con ella.
        </p>
      )}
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
    </div>
  );
}
