"use client";

import { useEffect, useId, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { CalendarPlus, Download } from "lucide-react";
import { enlaceGoogleCalendar, type EventoCalendario } from "@/lib/comunidades/eventos/calendario";
import { rutaIcs } from "@/lib/comunidades/eventos/vista-evento";
import { EnlaceExterno } from "../enlace-externo";
import { CLASE_BOTON_EVENTO } from "./estilos";

/** Una fecha ilegible hace lanzar al armado del enlace: sin enlace, no se rompe la pagina. */
function enlaceGoogleSeguro(evento: EventoCalendario): string | null {
  try {
    return enlaceGoogleCalendar(evento);
  } catch {
    return null;
  }
}

/**
 * "Agregar a mi calendario".
 *
 * En la web: "Descargar .ics" (la ruta del evento, que pide sesion) y
 * "Google Calendar". En la app, solo Google con EnlaceExterno: el WebView no
 * baja archivos.
 *
 * La plataforma se decide DESPUES de montar, como offline-detector.tsx: el
 * servidor no sabe si lo abre la app, asi que el servidor y el primer render
 * del cliente pintan la version web, y la app cambia a la suya al montar.
 *
 * Un evento cancelado no ofrece Google: la plantilla crearia un evento activo.
 * El .ics si sigue, con STATUS:CANCELLED y el mismo UID, para que el
 * calendario que ya lo tenia lo marque cancelado.
 */
export function AgregarCalendario({ evento }: { evento: EventoCalendario }) {
  const idTitulo = useId();
  const [nativa, setNativa] = useState(false);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- la plataforma solo se conoce en el cliente; el primer render tiene que ser el del servidor
    setNativa(Capacitor.isNativePlatform());
  }, []);

  const google = evento.cancelado ? null : enlaceGoogleSeguro(evento);
  // Ruta relativa: el .ics se pide al origen donde esta la sesion.
  const ics = nativa ? null : rutaIcs(evento.url);
  if (!google && !ics) return null;

  return (
    <section aria-labelledby={idTitulo} className="space-y-2">
      <h2 id={idTitulo} className="text-sm font-semibold text-[color:var(--fg)]">
        Agregar a mi calendario
      </h2>
      <div className="flex flex-wrap gap-2">
        {ics && (
          // <a> y no <Link>: es un archivo, no una pagina del router.
          <a href={ics} data-interaccion-control="calendario_evento" className={CLASE_BOTON_EVENTO}>
            <Download className="h-4 w-4" aria-hidden="true" />
            Descargar .ics
          </a>
        )}
        {google && (
          <EnlaceExterno href={google} data-interaccion-control="calendario_evento" className={CLASE_BOTON_EVENTO}>
            <CalendarPlus className="h-4 w-4" aria-hidden="true" />
            Google Calendar
          </EnlaceExterno>
        )}
      </div>
    </section>
  );
}
