"use client";

import { useEffect } from "react";

import { createClient } from "@/lib/supabase/client";
import { canalesGestionados } from "@/lib/realtime/canales-gestionados";
import { invalidateSessionData } from "@/lib/session-events";

/**
 * Mantiene al dia las conversaciones de WhatsApp dentro de la lista de /chat:
 * cuando llega un mensaje, se responde o se marca leida, pide otra vez
 * /api/session/chats. La suscripcion pasa por la RLS (el negocio solo recibe
 * cambios de sus filas) y por canalesGestionados, que la pausa en segundo
 * plano y la reconecta sola. Solo se monta para quien tiene un numero
 * conectado: el resto de usuarios no abre este canal.
 */
export function WhatsAppEnVivo({ negocioId }: { negocioId: string }) {
  useEffect(() => {
    if (!negocioId) return;
    const supabase = createClient();
    const controller = canalesGestionados(supabase);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;
    const programar = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!disposed) invalidateSessionData("/api/session/chats");
      }, 400);
    };
    const unregister = controller.registrar(`wa-chat-lista:${negocioId}`, ({ vigente }) =>
      supabase
        .channel(`wa-chat-lista:${negocioId}`)
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "conversaciones_whatsapp", filter: `negocio_id=eq.${negocioId}` },
          () => {
            if (vigente()) programar();
          },
        )
        .subscribe(),
    );
    return () => {
      disposed = true;
      clearTimeout(timer);
      unregister();
    };
  }, [negocioId]);

  return null;
}
