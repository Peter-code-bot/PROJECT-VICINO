"use client";

import { useRef } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { olvidarDesvios } from "@/app/(auth)/confirmar-cuenta/acciones";
import { UserAvatar } from "@/components/ui/user-avatar";
import { conTope } from "@/lib/auth/con-tope";
import { anotarLlegada } from "@/lib/auth/llegada";
import { destinoAutenticadoSeguro } from "@/lib/auth/destino-seguro";
import { rutaDelCodigo } from "@/lib/auth/segundo-factor-al-entrar";
import type { Cuenta } from "@/lib/cuentas/boveda";
import { aplicarCuenta, nombreVisible } from "@/lib/cuentas/cambio";
import { puertoCambioReal } from "@/lib/cuentas/puertos";
import { useCuentas } from "@/lib/cuentas/use-cuentas";
import { useQuitarCuenta } from "./use-quitar-cuenta";

/** Si a estas alturas la pantalla sigue aquí, la navegación se perdió: se puede repetir. */
const ESPERA_A_IRSE_MS = 10_000;

interface ContinuarComoProps {
  /** El `next` de la dirección, sin revisar. */
  destino: string | null;
  /** La cuenta que está entrando. La guarda /login, que mientras tanto no envía el formulario. */
  entrando: string | null;
  setEntrando: (userId: string | null) => void;
  /** Si ya se está entrando con el formulario o con un proveedor. */
  bloqueado: boolean;
  setError: (mensaje: string) => void;
  setEmail: (correo: string) => void;
}

/**
 * Las cuentas guardadas en este dispositivo, para entrar desde /login sin la contraseña.
 *
 * Hay cuentas guardadas y no hay sesión cuando la sesión se perdió, cuando no se pudo pasar
 * a la siguiente al salir o cuando se eliminó la que estaba abierta. La cuenta que se cierra
 * con «Cerrar sesión» deja de estar guardada al tocar el botón, conteste lo que conteste Auth,
 * así que no aparece aquí. La que se cerró desde otro dispositivo sí: su sesión ya no sirve,
 * pero su nombre, su correo y su foto siguen a la vista hasta que alguien la quita.
 */
export function ContinuarComo({ destino, entrando, setEntrando, bloqueado, setError, setEmail }: ContinuarComoProps) {
  const router = useRouter();
  const cuentas = useCuentas();
  const tituloRef = useRef<HTMLParagraphElement>(null);
  const { pedir, dialogo } = useQuitarCuenta({
    enfocarSinFila: () => (tituloRef.current ?? document.getElementById("email"))?.focus(),
  });

  if (cuentas.length === 0) return null;
  const ocupada = bloqueado || entrando !== null;

  async function entrar(cuenta: Cuenta) {
    setError("");
    setEntrando(cuenta.userId);
    let dentro = false;
    try {
      // Quien llegó desviado a /login volvería aquí si el navegador recuerda ese desvío. Va antes
      // de entrar: con sesión, el proxy ya no deja que una acción llegue a /login.
      const olvidados = await conTope(olvidarDesvios()).then(() => true, () => false);
      const resultado = await aplicarCuenta(cuenta, puertoCambioReal());
      if (!resultado.ok) {
        setError(resultado.mensaje);
        if (resultado.motivo === "vencida") setEmail(cuenta.email);
        return;
      }
      dentro = true;
      const siguiente = destinoAutenticadoSeguro(destino);
      anotarLlegada(siguiente);
      const ruta = resultado.faltaCodigo ? rutaDelCodigo(siguiente) : siguiente;
      // Mismo compás que al cambiar de cuenta: en iOS la cookie tarda en guardarse.
      setTimeout(() => (olvidados ? router.replace(ruta) : window.location.replace(ruta)), 50);
      setTimeout(() => setEntrando(null), ESPERA_A_IRSE_MS);
    } finally {
      // Si entró, sigue bloqueado hasta que la pantalla se va; si no, por lo que sea, se libera.
      if (!dentro) setEntrando(null);
    }
  }

  return (
    <div className="space-y-2">
      <p ref={tituloRef} tabIndex={-1} className="text-sm font-medium text-foreground/80">Continuar como</p>
      <ul className="space-y-2" aria-label="Cuentas guardadas en este dispositivo">
        {cuentas.map((cuenta, indice) => {
          const nombre = nombreVisible(cuenta);
          const idCorreo = `continuar-como-${indice}`;
          return (
            <li key={cuenta.userId} className="flex items-center rounded-xl border border-border/50">
              <button
                type="button"
                onClick={() => entrar(cuenta)}
                disabled={ocupada}
                aria-label={`Continuar como ${nombre}`}
                aria-describedby={idCorreo}
                className="flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-xl px-3 py-2 text-left transition-colors hover:bg-muted disabled:opacity-60"
              >
                {entrando === cuenta.userId ? (
                  <Loader2 className="h-10 w-10 shrink-0 animate-spin p-2 text-brand-texto" aria-hidden="true" />
                ) : (
                  <UserAvatar src={cuenta.foto} name={nombre} size="md" />
                )}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold text-foreground">{nombre}</span>
                  <span id={idCorreo} className="block truncate text-xs text-muted-foreground">{cuenta.email}</span>
                </span>
              </button>
              <button
                type="button"
                onClick={(evento) => pedir(cuenta, evento.currentTarget)}
                disabled={ocupada}
                aria-label={`Quitar ${nombre} de este dispositivo`}
                className="min-h-12 shrink-0 rounded-xl px-3 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-[color:var(--danger)] disabled:opacity-60"
              >
                Quitar
              </button>
            </li>
          );
        })}
      </ul>
      {dialogo}
      <div className="relative py-2">
        <div className="absolute inset-0 flex items-center">
          <span className="w-full border-t border-border/50" />
        </div>
        <div className="relative flex justify-center text-xs uppercase">
          <span className="bg-auth-card px-3 text-muted-foreground font-medium tracking-wider">o con otra cuenta</span>
        </div>
      </div>
    </div>
  );
}
