"use client";

import { useCallback, useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Bell, CalendarDays, MessageCircle } from "lucide-react";
import {
  leerPermisoPush,
  pedirPermisoPush,
  type EstadoPermisoPush,
} from "@/hooks/usePushNotifications";
import { OnboardingActions, OnboardingShell } from "@/components/onboarding/onboarding-shell";
import { conTope, esTope } from "@/lib/auth/con-tope";
import { reportarError } from "@/lib/observability/reportar";

interface PedirPermisoProps {
  /** The legacy page validates this against its destination whitelist. */
  siguiente?: string;
  /** Persist the next step before navigation. A rejection leaves a retry here. */
  onContinue?: () => Promise<void>;
  backHref?: string;
  onBack?: () => void;
  disabled?: boolean;
  status?: ReactNode;
  onPermissionChange?: (permission: EstadoPermisoPush, source: "read" | "request") => void;
  step?: number;
  totalSteps?: number;
  progressPending?: boolean;
  progressComplete?: boolean;
}

// Lo que hoy suena en el teléfono. De las comunidades, solo los recordatorios
// de los eventos (20261229000200): lo demás se queda en la campana.
const MOTIVOS = [
  { Icono: MessageCircle, texto: "Mensajes de personas que quieren comprarte." },
  { Icono: CalendarDays, texto: "Citas, confirmaciones de venta y recordatorios de los eventos a los que vas." },
  { Icono: Bell, texto: "Los demás avisos te esperan en la campana de la app." },
] as const;

// A person may take time to answer the native dialog. The cap also provides
// an exit when a native plugin promise never resolves.
const TOPE_PERMISO_MS = 60_000;

function permisoResuelto(estado: EstadoPermisoPush | null) {
  return estado === "concedido" || estado === "no-nativo" || estado === "denegado";
}

export function PedirPermiso({
  siguiente = "/completar-perfil/listo",
  onContinue,
  backHref,
  onBack,
  disabled = false,
  status,
  onPermissionChange,
  step,
  totalSteps,
  progressPending,
  progressComplete,
}: PedirPermisoProps) {
  const router = useRouter();
  const [permiso, setPermiso] = useState<EstadoPermisoPush | null>(null);
  const [pidiendo, setPidiendo] = useState(false);
  const [saliendo, setSaliendo] = useState(false);
  const [error, setError] = useState<string>();
  const [, startTransition] = useTransition();
  const callbackRef = useRef(onContinue);
  const permissionCallbackRef = useRef(onPermissionChange);
  const destinoRef = useRef(siguiente);
  const montadoRef = useRef(true);
  const salidaEnCursoRef = useRef(false);
  const peticionEnCursoRef = useRef(false);
  const intentoManualRef = useRef(false);

  useEffect(() => {
    callbackRef.current = onContinue;
    permissionCallbackRef.current = onPermissionChange;
    destinoRef.current = siguiente;
  }, [onContinue, siguiente, onPermissionChange]);

  const continuar = useCallback(() => {
    if (salidaEnCursoRef.current) return;
    salidaEnCursoRef.current = true;
    setError(undefined);
    setSaliendo(true);
    startTransition(async () => {
      try {
        await callbackRef.current?.();
        // The shared controller handles local navigation; legacy pages use the router.
        if (montadoRef.current && !callbackRef.current) router.replace(destinoRef.current);
      } catch (err) {
        salidaEnCursoRef.current = false;
        if (!montadoRef.current) return;
        setSaliendo(false);
        setError("No pudimos guardar tu avance. Revisa tu conexión e inténtalo de nuevo.");
        if (!esTope(err)) {
          reportarError(err, {
            tags: { pantalla: "activar-notificaciones", accion: "guardarAvance" },
          });
        }
      }
    });
  }, [router, startTransition]);

  useEffect(() => {
    let vivo = true;
    montadoRef.current = true;
    // Reading is bounded but never disables either action. An unknown bridge
    // state still leaves the manual Continue and Skip exits available.
    void conTope(leerPermisoPush()).then((estado) => {
      if (!vivo) return;
      setPermiso(estado);
      permissionCallbackRef.current?.(estado, "read");
      // A resolved permission shows a manual Continue. Returning here must never bounce forward.
    }).catch((err: unknown) => {
      if (!vivo) return;
      setPermiso("error");
      if (!esTope(err)) {
        reportarError(err, {
          tags: { pantalla: "activar-notificaciones", accion: "leerPermiso" },
        });
      }
    });
    return () => {
      vivo = false;
      montadoRef.current = false;
    };
  }, []);

  async function activar() {
    if (peticionEnCursoRef.current || salidaEnCursoRef.current) return;
    intentoManualRef.current = true;
    peticionEnCursoRef.current = true;
    setPidiendo(true);
    setError(undefined);
    let estado: EstadoPermisoPush;
    try {
      estado = await conTope(pedirPermisoPush(), TOPE_PERMISO_MS);
    } catch (err) {
      if (!esTope(err)) {
        reportarError(err, {
          tags: { pantalla: "activar-notificaciones", accion: "pedirPermiso" },
        });
      }
      estado = "error";
    }
    peticionEnCursoRef.current = false;
    if (!montadoRef.current) return;
    setPidiendo(false);
    setPermiso(estado);
    permissionCallbackRef.current?.(estado, "request");
    // Permission refusal, errors and expiry do not prevent using VICINO.
    // Saving the next step must still succeed before replacing the route.
    continuar();
  }

  function omitir() {
    intentoManualRef.current = true;
    continuar();
  }

  const ocupado = pidiendo || saliendo;

  return (
    <OnboardingShell
      title={permiso === "concedido" ? "Tus notificaciones están activadas" : "Activa las notificaciones"}
      description={permiso === "concedido" ? "Ya puedes recibir avisos de tus mensajes, citas y ventas." : "Recibe los avisos importantes de tus mensajes, citas y ventas."}
      backHref={backHref}
      onBack={onBack}
      step={step}
      totalSteps={totalSteps}
      progressPending={progressPending}
      progressComplete={progressComplete}
      busy={ocupado}
      error={error}
      footer={
        <OnboardingActions
          busy={ocupado || disabled}
          onContinue={() => {
            if (permisoResuelto(permiso) || (intentoManualRef.current && permiso === "error")) {
              continuar();
            } else {
              void activar();
            }
          }}
          onSkip={omitir}
        />
      }
    >
      {status}
      <div className="mb-6 flex h-16 w-16 items-center justify-center rounded-2xl bg-brand-tint text-brand-texto">
        <Bell className="h-8 w-8" aria-hidden="true" />
      </div>
      <ul className="space-y-5">
        {MOTIVOS.map(({ Icono, texto }) => (
          <li key={texto} className="flex items-start gap-3">
            <Icono className="mt-0.5 h-5 w-5 shrink-0 text-brand-texto" aria-hidden="true" />
            <span className="text-base leading-relaxed text-fg">{texto}</span>
          </li>
        ))}
      </ul>
      <p className="mt-6 text-sm leading-relaxed text-fg-muted">
        Puedes elegir qué recibir en Configuración cuando quieras.
      </p>
      {permiso === "denegado" && <p className="mt-4 text-sm text-fg-muted">Puedes activar los avisos desde los ajustes del teléfono cuando quieras.</p>}
    </OnboardingShell>
  );
}
