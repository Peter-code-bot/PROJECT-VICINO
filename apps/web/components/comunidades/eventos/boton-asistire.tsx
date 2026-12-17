"use client";

import { useOptimistic, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";
import { hapticMedium } from "@/lib/haptics";
import { Button } from "@/components/ui/button";
import { CODIGO_PERMISO, MENSAJE_GENERICO, traducirErrorComunidad } from "@/lib/comunidades/errores";
import { marcarAsistencia } from "@/app/(marketplace)/comunidades/acciones-eventos";

interface BotonAsistireProps {
  eventId: string;
  /** yo_asisto de la base. */
  asistire: boolean;
  /** Con cupo y sin lugares. Quien ya va puede desmarcarse igual. */
  lleno: boolean;
  /** Es miembro: alternar_asistencia_evento solo deja marcar a los miembros. */
  puedeAsistir: boolean;
  className?: string;
}

/**
 * Lo que alternar_asistencia_evento le dice a quien no es miembro, con sus
 * tildes: se ensena antes de que lo intente, sin copy nuevo.
 */
const POR_QUE_NO_MIEMBRO = traducirErrorComunidad({
  code: CODIGO_PERMISO,
  message: "Unete a la comunidad para asistir.",
});

/**
 * "Asistire": manda el estado DESEADO (no un alternar), asi un doble toque no
 * desmarca. Optimista mientras espera, deshabilitado hasta que la base
 * responde; la accion revalida y la pagina llega con el conteo nuevo. Si falla
 * vuelve solo al estado anterior y se pide la pagina otra vez, por si el
 * evento cambio (se lleno, se cancelo) entre la lectura y el toque.
 *
 * Cancelado o terminado no llegan aqui: la pagina no ofrece el boton.
 */
export function BotonAsistire({ eventId, asistire, lleno, puedeAsistir, className }: BotonAsistireProps) {
  const router = useRouter();
  const [pendiente, iniciar] = useTransition();
  // La ultima respuesta de la base; la prop manda cuando cambia (revalidacion
  // o router.refresh), y se adopta sin un efecto.
  const [confirmado, setConfirmado] = useState(asistire);
  const [propPrevia, setPropPrevia] = useState(asistire);
  if (propPrevia !== asistire) {
    setPropPrevia(asistire);
    setConfirmado(asistire);
  }
  const [marcado, marcarOptimista] = useOptimistic(confirmado);

  // Quien ya va siempre puede desmarcarse; quien no, solo si es miembro y queda lugar.
  const bloqueado = !marcado && (!puedeAsistir || lleno);

  function alternar() {
    const deseado = !marcado;
    void hapticMedium();
    iniciar(async () => {
      marcarOptimista(deseado);
      try {
        const r = await marcarAsistencia(eventId, deseado);
        if ("error" in r) {
          toast.error(r.error);
          router.refresh();
          return;
        }
        setConfirmado(r.data.asistire);
      } catch {
        toast.error(MENSAJE_GENERICO);
      }
    });
  }

  return (
    <div className={cn("space-y-2", className)}>
      <Button
        type="button"
        variant={marcado ? "secondary" : "primary"}
        size="lg"
        className="w-full rounded-full"
        onClick={alternar}
        disabled={bloqueado}
        loading={pendiente}
        aria-pressed={marcado}
        data-interaccion-control={marcado ? "quitar_asistencia_evento" : "asistir_evento"}
      >
        {!pendiente && marcado && <Check className="h-5 w-5" aria-hidden="true" />}
        {!marcado && lleno ? "Cupo lleno" : "Asistiré"}
      </Button>
      {!marcado && !puedeAsistir && (
        <p className="text-center text-xs text-[color:var(--fg-muted)]">{POR_QUE_NO_MIEMBRO}</p>
      )}
    </div>
  );
}
