"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { olvidarDesvios } from "@/app/(auth)/confirmar-cuenta/acciones";
import { UserAvatar } from "@/components/ui/user-avatar";
import { conTope } from "@/lib/auth/con-tope";
import { destinoAutenticadoSeguro } from "@/lib/auth/destino-seguro";
import type { Cuenta } from "@/lib/cuentas/boveda";
import { aplicarCuenta, nombreVisible } from "@/lib/cuentas/cambio";
import { puertoCambioReal } from "@/lib/cuentas/puertos";
import { useCuentas } from "@/lib/cuentas/use-cuentas";

interface ContinuarComoProps {
  /** El `next` de la dirección, sin revisar. */
  destino: string | null;
  setError: (mensaje: string) => void;
  setEmail: (correo: string) => void;
}

/**
 * Las cuentas guardadas en este dispositivo, para entrar desde /login sin la contraseña.
 *
 * Hay cuentas guardadas y no hay sesión cuando la sesión se perdió, cuando no se pudo pasar
 * a la siguiente al salir o cuando se eliminó la que estaba abierta. La cuenta que se cierra
 * con «Cerrar sesión» deja de estar guardada, así que no aparece aquí.
 */
export function ContinuarComo({ destino, setError, setEmail }: ContinuarComoProps) {
  const router = useRouter();
  const cuentas = useCuentas();
  const [entrando, setEntrando] = useState<string | null>(null);

  if (cuentas.length === 0) return null;

  async function entrar(cuenta: Cuenta) {
    setError("");
    setEntrando(cuenta.userId);
    // Quien llegó desviado a /login volvería aquí si el navegador recuerda ese desvío. Va antes
    // de entrar: con sesión, el proxy ya no deja que una acción llegue a /login.
    const olvidados = await conTope(olvidarDesvios()).then(() => true, () => false);
    const resultado = await aplicarCuenta(cuenta, puertoCambioReal());
    if (!resultado.ok) {
      setEntrando(null);
      setError(resultado.mensaje);
      if (resultado.motivo === "vencida") setEmail(cuenta.email);
      return;
    }
    const ruta = destinoAutenticadoSeguro(destino);
    // Mismo compás que al cambiar de cuenta: en iOS la cookie tarda en guardarse.
    setTimeout(() => (olvidados ? router.replace(ruta) : window.location.replace(ruta)), 50);
  }

  return (
    <div className="space-y-2">
      <p className="text-sm font-medium text-foreground/80">Continuar como</p>
      <ul className="space-y-2" aria-label="Cuentas guardadas en este dispositivo">
        {cuentas.map((cuenta) => {
          const nombre = nombreVisible(cuenta);
          const idCorreo = `continuar-como-${cuenta.userId}`;
          return (
            <li key={cuenta.userId}>
              <button
                type="button"
                onClick={() => entrar(cuenta)}
                disabled={entrando !== null}
                aria-label={`Continuar como ${nombre}`}
                aria-describedby={idCorreo}
                className="flex min-h-14 w-full items-center gap-3 rounded-xl border border-border/50 px-3 py-2 text-left transition-colors hover:bg-muted disabled:opacity-60"
              >
                {entrando === cuenta.userId ? (
                  <Loader2 className="h-10 w-10 shrink-0 animate-spin p-2 text-[color:var(--brand)]" aria-hidden="true" />
                ) : (
                  <UserAvatar src={cuenta.foto} name={nombre} size="md" />
                )}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold text-foreground">{nombre}</span>
                  <span id={idCorreo} className="block truncate text-xs text-muted-foreground">{cuenta.email}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <div className="relative py-2">
        <div className="absolute inset-0 flex items-center">
          <span className="w-full border-t border-border/50" />
        </div>
        <div className="relative flex justify-center text-xs uppercase">
          <span className="bg-auth-card px-3 text-muted-foreground/60 font-medium tracking-wider">o con otra cuenta</span>
        </div>
      </div>
    </div>
  );
}
