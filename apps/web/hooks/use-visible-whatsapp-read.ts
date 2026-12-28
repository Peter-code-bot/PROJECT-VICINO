"use client";

import { useEffect } from "react";
import { marcarLeidaWhatsApp } from "@/app/(marketplace)/chat/whatsapp/actions";

/**
 * Marca leida la conversacion solo mientras se ve: el cliente recibe las
 * palomitas azules, y una pestana oculta no es haberlo leido. Lo que queda
 * pendiente, o falla, se intenta al volver a la pagina; nunca en bucle.
 *
 * `porLeer` cambia con cada mensaje sin leer y es null cuando no hay ninguno.
 * `marcarLeida` es la accion de su red.
 */
export function useVisibleWhatsAppRead(
  conversacionId: string,
  porLeer: string | null,
  marcarLeida: (datos: { conversacionId: string }) => Promise<{ ok: boolean }> = marcarLeidaWhatsApp,
) {
  useEffect(() => {
    if (!porLeer) return;
    let enCursoOHecho = false;
    const marcar = async () => {
      if (enCursoOHecho || document.visibilityState !== "visible") return;
      enCursoOHecho = true;
      try {
        enCursoOHecho = (await marcarLeida({ conversacionId })).ok;
      } catch {
        enCursoOHecho = false;
      }
    };
    void marcar();
    document.addEventListener("visibilitychange", marcar);
    window.addEventListener("focus", marcar);
    return () => {
      document.removeEventListener("visibilitychange", marcar);
      window.removeEventListener("focus", marcar);
    };
  }, [conversacionId, porLeer, marcarLeida]);
}
