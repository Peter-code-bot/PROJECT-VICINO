"use client";

import { useEffect, useId, useState } from "react";
import { toast } from "sonner";
import { Copy, MessageCircle, Share2 } from "lucide-react";
import { enlaceWhatsApp } from "@/lib/comunidades/invitaciones";
import { resumenEvento, textoCompartirEvento } from "@/lib/comunidades/eventos/vista-evento";
import { EnlaceExterno } from "../enlace-externo";
import { CLASE_BOTON_EVENTO } from "./estilos";

interface CompartirEventoProps {
  titulo: string;
  comunidadNombre: string;
  horario: string;
  lugarNombre: string;
  url: string;
}

/**
 * Acciones de difusion en 1 toque para eventos de comunidades publicas:
 * copiar el enlace directo, enviarlo por WhatsApp o abrir la hoja nativa de
 * compartir en el navegador movil.
 */
export function CompartirEvento({
  titulo,
  comunidadNombre,
  horario,
  lugarNombre,
  url,
}: CompartirEventoProps) {
  const idTitulo = useId();
  const [puedeCompartir, setPuedeCompartir] = useState(false);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- navigator.share solo existe en el cliente; el primer render coincide con SSR
    setPuedeCompartir(typeof navigator !== "undefined" && typeof navigator.share === "function");
  }, []);

  const datos = { titulo, comunidadNombre, horario, lugarNombre };
  const whatsapp = enlaceWhatsApp(textoCompartirEvento({ ...datos, url }));

  async function copiarEnlace(): Promise<void> {
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Enlace del evento copiado");
    } catch {
      toast.error("No se pudo copiar el enlace. Compártelo con WhatsApp.");
    }
  }

  async function compartirNativo(): Promise<void> {
    try {
      // El texto va sin la direccion: varias apps juntan `text` y `url`, y saldria dos veces.
      await navigator.share({ title: titulo, text: resumenEvento(datos), url });
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") return;
      await copiarEnlace();
    }
  }

  return (
    <section aria-labelledby={idTitulo} className="space-y-2">
      <h2 id={idTitulo} className="text-sm font-semibold text-[color:var(--fg)]">
        Compartir evento
      </h2>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => void copiarEnlace()} className={CLASE_BOTON_EVENTO}>
          <Copy className="h-4 w-4" aria-hidden="true" />
          Copiar enlace
        </button>
        <EnlaceExterno href={whatsapp} className={CLASE_BOTON_EVENTO}>
          <MessageCircle className="h-4 w-4" aria-hidden="true" />
          WhatsApp
        </EnlaceExterno>
        {puedeCompartir && (
          <button type="button" onClick={() => void compartirNativo()} className={CLASE_BOTON_EVENTO}>
            <Share2 className="h-4 w-4" aria-hidden="true" />
            Compartir
          </button>
        )}
      </div>
    </section>
  );
}
