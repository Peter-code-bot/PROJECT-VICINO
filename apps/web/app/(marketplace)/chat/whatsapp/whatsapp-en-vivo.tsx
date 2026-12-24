"use client";

import { useEffect, useEffectEvent } from "react";

import { createClient } from "@/lib/supabase/client";
import { canalesGestionados } from "@/lib/realtime/canales-gestionados";
import { invalidateSessionData } from "@/lib/session-events";

/**
 * Mantiene al dia las conversaciones de WhatsApp dentro de la lista de /chat (y,
 * con su `tabla`, las de Instagram y Messenger): cuando llega un mensaje, se
 * responde o se marca leida, pide otra vez /api/session/chats. La suscripcion
 * pasa por la RLS (el negocio solo recibe cambios de sus filas) y por
 * canalesGestionados, que la pausa en segundo plano y la reconecta sola. Solo se
 * monta para quien tiene una cuenta conectada: el resto no abre este canal.
 */
export function WhatsAppEnVivo({
  negocioId,
  tabla = "conversaciones_whatsapp",
  faltanNombres = false,
}: {
  negocioId: string;
  tabla?: "conversaciones_whatsapp" | "conversaciones_meta";
  /** El servidor los pide al entregar la lista: pueden guardarse antes de que aqui se escuche. */
  faltanNombres?: boolean;
}) {
  const alConectar = useEffectEvent((pedirLista: () => void) => {
    if (faltanNombres) pedirLista();
  });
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
    const enVivo = `chat-lista:${tabla}:${negocioId}`;
    const unregister = controller.registrar(enVivo, ({ vigente }) =>
      supabase
        .channel(enVivo)
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: tabla, filter: `negocio_id=eq.${negocioId}` },
          () => {
            if (vigente()) programar();
          },
        )
        .subscribe((status) => {
          if (vigente() && status === "SUBSCRIBED") alConectar(programar);
        }),
    );
    return () => {
      disposed = true;
      clearTimeout(timer);
      unregister();
    };
  }, [negocioId, tabla]);

  return null;
}
