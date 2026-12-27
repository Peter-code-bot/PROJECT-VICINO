"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useOlvidarAltura } from "@/hooks/use-request-return-scroll";
import { MIS_SOLICITUDES } from "@/lib/solicitudes/request-navigation";
import { borradorDe, type SolicitudPorRepetir } from "@/lib/solicitudes/volver-a-pedir";
import { createClient } from "@/lib/supabase/client";
import type { BorradorDeSolicitud, CreateRequestDrawer } from "./create-request-drawer";

interface VolverAPedirProps {
  solicitud: SolicitudPorRepetir;
  userId: string;
  /** Sin esto, al publicarla lleva a Mis solicitudes. */
  alPublicar?: () => void;
}

/**
 * Para una solicitud propia que ya no está abierta: el formulario de siempre, lleno con lo que decía.
 * La persona lo revisa y lo publica; la vieja se queda como estaba.
 */
export function VolverAPedir({ solicitud, userId, alPublicar }: VolverAPedirProps) {
  const router = useRouter();
  const olvidarAltura = useOlvidarAltura(`mias:${userId}`);
  const botonRef = useRef<HTMLButtonElement>(null);
  const [abriendo, setAbriendo] = useState(false);
  const [hoja, setHoja] = useState<{ Formulario: typeof CreateRequestDrawer; borrador: BorradorDeSolicitud } | null>(null);
  // Un toque fuera cierra la hoja: lo que ya se cambió se queda para la próxima vez.
  const [escrito, setEscrito] = useState<BorradorDeSolicitud | null>(null);

  const abrir = async () => {
    if (abriendo) return;
    setAbriendo(true);
    try {
      // El formulario trae el mapa y el buscador de categorías: baja al pedirlo, no con la ficha.
      const [{ CreateRequestDrawer: Formulario }, borrador] = await Promise.all([
        import("./create-request-drawer"),
        escrito ?? borradorDe(createClient(), solicitud),
      ]);
      setHoja({ Formulario, borrador });
    } catch {
      toast.error("No se pudo abrir. Revisa tu conexión e inténtalo de nuevo.");
    } finally {
      setAbriendo(false);
    }
  };

  const cerrar = (cambiado: BorradorDeSolicitud | null) => {
    setHoja(null);
    if (cambiado) setEscrito(cambiado);
    botonRef.current?.focus({ preventScroll: true });
  };

  const publicada = () => {
    setHoja(null);
    setEscrito(null);
    toast.success("Tu solicitud ya está publicada.");
    if (alPublicar) { alPublicar(); return; }
    // La nueva es la primera: la lista se abre arriba, y no donde se quedó.
    olvidarAltura();
    router.push(MIS_SOLICITUDES);
  };

  const texto = abriendo ? "Abriendo…" : "Volver a pedir";
  return (
    <>
      <button
        ref={botonRef}
        type="button"
        aria-label={`${texto}: ${solicitud.title}`}
        aria-busy={abriendo}
        onClick={abrir}
        data-interaccion-control="abrir_crear_solicitud"
        className="min-h-11 shrink-0 rounded-xl border border-border px-4 text-sm font-semibold text-foreground transition-colors hover:bg-muted"
      >
        {texto}
      </button>
      {hoja && <hoja.Formulario borrador={hoja.borrador} onClose={cerrar} onCreated={publicada} />}
    </>
  );
}
