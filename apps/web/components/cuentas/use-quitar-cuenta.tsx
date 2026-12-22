"use client";

import { useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import type { Cuenta } from "@/lib/cuentas/boveda";
import { nombreVisible } from "@/lib/cuentas/cambio";
import { reportarCuentas, revocarCuentaGuardada } from "@/lib/cuentas/puertos";
import { ConfirmacionCuenta } from "./confirmacion-cuenta";

interface OpcionesQuitar {
  /** Cómo llama la pantalla a donde está guardada: /login también se abre en una computadora. */
  aparato: "teléfono" | "dispositivo";
  /** La de la sesión abierta: no se quita, se cierra. */
  activa?: string;
  /** A dónde va el foco si el botón ya no está, porque su fila se fue. */
  enfocarSinFila: () => void;
}

interface QuitarCuenta {
  pendiente: boolean;
  /** Abre la confirmación. Al cerrarla, el foco regresa a ese botón. */
  pedir: (cuenta: Cuenta, boton: HTMLElement) => void;
  dialogo: ReactNode;
}

/** «Quitar» una cuenta guardada, con su confirmación: en Configuración y en /login. */
export function useQuitarCuenta({ aparato, activa, enfocarSinFila }: OpcionesQuitar): QuitarCuenta {
  const [confirmar, setConfirmar] = useState<Cuenta | null>(null);
  const [pendiente, setPendiente] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ocupadoRef = useRef(false);
  const abiertaRef = useRef(false);
  const botonRef = useRef<HTMLElement | null>(null);
  const nombre = confirmar ? nombreVisible(confirmar) : null;

  function pedir(cuenta: Cuenta, boton: HTMLElement) {
    botonRef.current = boton;
    abiertaRef.current = true;
    setError(null);
    setConfirmar(cuenta);
  }

  function cerrar() {
    abiertaRef.current = false;
    setConfirmar(null);
    setError(null);
  }

  async function quitar() {
    if (!confirmar || confirmar.userId === activa || ocupadoRef.current) return;
    const cuenta = confirmar;
    ocupadoRef.current = true;
    setPendiente(true);
    setError(null);
    try {
      // Revocación local con el candado de la cuenta y su entrada releída
      // dentro: persiste los tokens rotados aunque falle /logout, sin cambiar
      // ultimoUso ni olvidar una sesión aún válida. Revocada, sale de la
      // bóveda antes de soltar el candado (lib/cuentas/revocar-guardada.ts).
      const resultado = await revocarCuentaGuardada(cuenta);
      if (!resultado.ok || resultado.sigueGuardada) {
        if (!resultado.ok) reportarCuentas("revocar", resultado.error, "warning");
        const mensaje = resultado.ok
          ? `La sesión de ${nombreVisible(cuenta)} ya se cerró, pero la cuenta sigue guardada en este ${aparato}. Inténtalo de nuevo.`
          : "No se pudo quitar la cuenta. Revisa tu conexión e inténtalo de nuevo.";
        if (abiertaRef.current) setError(mensaje);
        else toast.error(mensaje);
        return;
      }
      cerrar();
      toast.success(`${nombreVisible(cuenta)} ya no está en este ${aparato}`);
    } finally {
      ocupadoRef.current = false;
      setPendiente(false);
    }
  }

  return {
    pendiente,
    pedir,
    dialogo: (
      <ConfirmacionCuenta open={confirmar !== null} onClose={cerrar} titulo={`¿Quitar ${nombre ?? "esta cuenta"}?`}
        descripcion={`Se cerrará solo su sesión guardada en este ${aparato}. Tendrás que volver a entrar para usarla aquí; tus otros dispositivos no se cerrarán.`}
        confirmar={`Confirmar quitar ${nombre ?? "cuenta"}`} pendiente={pendiente}
        onConfirmar={() => void quitar()} restaurarFoco={() => {
          if (botonRef.current?.isConnected) botonRef.current.focus();
          else enfocarSinFila();
        }}>
        {error && <p role="alert" className="text-sm text-[color:var(--danger)]">{error}</p>}
      </ConfirmacionCuenta>
    ),
  };
}
