"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { closePurchaseRequest } from "@/app/actions/purchase-request";
import { ConfirmacionCuenta } from "@/components/cuentas/confirmacion-cuenta";
import { conTope } from "@/lib/auth/con-tope";
import { avisarError } from "@/lib/avisar-error";
import { invalidateSessionData } from "@/lib/session-events";
import { sinLanzar } from "@/lib/sin-lanzar";

/** Para quien ya consiguió lo que buscaba. La página solo lo pinta a su dueño y con la solicitud abierta. */
export function CerrarSolicitud({ requestId }: { requestId: string }) {
  const router = useRouter();
  const botonRef = useRef<HTMLButtonElement>(null);
  const yaCerrada = useRef(false);
  const [preguntando, setPreguntando] = useState(false);
  const [cerrando, setCerrando] = useState(false);
  const [actualizando, startTransition] = useTransition();

  const cerrar = async () => {
    if (cerrando) return;
    setCerrando(true);
    const resultado = await sinLanzar(
      conTope(closePurchaseRequest(requestId)),
      "No sabemos si se cerró. Revisa tu conexión y vuelve a intentarlo.",
    );
    setCerrando(false);
    setPreguntando(false);
    if ("error" in resultado) {
      avisarError(resultado.error);
      return;
    }
    yaCerrada.current = true;
    if (resultado.status === "closed") toast.success("Solicitud cerrada.");
    else toast.info(resultado.message);
    invalidateSessionData();
    startTransition(() => router.refresh());
  };

  return (
    <>
      <button
        ref={botonRef}
        type="button"
        disabled={actualizando}
        onClick={() => setPreguntando(true)}
        className="min-h-11 shrink-0 rounded-xl border border-border px-4 text-sm font-semibold text-foreground transition-colors hover:bg-muted disabled:opacity-60"
      >
        Cerrar solicitud
      </button>
      <ConfirmacionCuenta
        open={preguntando}
        onClose={() => setPreguntando(false)}
        titulo="¿Cerrar tu solicitud?"
        descripcion="Dejará de recibir ofertas y de salir en Inicio. Las que ya recibiste se quedan aquí. Les avisaremos a quienes te hicieron una oferta. No podrás volver a abrirla."
        confirmar="Cerrar solicitud"
        cancelar="No, volver"
        botones="lg"
        pendiente={cerrando}
        onConfirmar={cerrar}
        // Ya cerrada, este botón se va al actualizar la página: el foco pasa al título que tiene al lado.
        restaurarFoco={() => (yaCerrada.current ? document.getElementById("ofertas-titulo") : botonRef.current)?.focus()}
      />
    </>
  );
}
