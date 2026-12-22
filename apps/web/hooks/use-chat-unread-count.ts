"use client";
import { invalidateSessionData } from "@/lib/session-events";

import { useCallback, useEffect, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { canalesGestionados, refrescoCoalescido } from "@/lib/realtime/canales-gestionados";
import { getTotalUnreadChats } from "@/app/(marketplace)/chat/actions";
import { BANDEJA_WHATSAPP_ACTIVA } from "@/lib/whatsapp/bandera";


export function useChatUnreadCount(userId: string, initialCount: number) {
  const [value, setValue] = useState({ userId, count: initialCount, pending: false });
  const retryRef = useRef<() => void>(() => {});
  const retry = useCallback(() => retryRef.current(), []);

  useEffect(() => {
    if (!userId) return;
    const supabase = createClient();
    const controller = canalesGestionados(supabase);
    let disposed = false;
    let revision = 0;
    const scopes = new Map<string, () => boolean>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const pending = () => {
      revision++;
      clearTimeout(timer);
      if (!disposed) setValue((v) => ({ userId, count: v.userId === userId ? v.count : initialCount, pending: true }));
    };
    const refresh = refrescoCoalescido(async () => {
      if (![...scopes.values()].some((vigente) => vigente())) return;
      const version = revision;
      const result = await getTotalUnreadChats();
      if (disposed || version !== revision) return;
      if (result.error || result.userId !== userId) { pending(); return; }
      setValue({ userId, count: result.count, pending: false });
    }, pending);
    /**
     * `avisar` solo es true cuando la base dijo que algo cambio.
     *
     * El primer `debounce()` de cada montaje sale del SUBSCRIBED, que no es un
     * cambio: es "el canal quedo abierto". Si eso invalidara la lista, cada
     * carga de /chat tiraria la semilla que el servidor acaba de sembrar 300 ms
     * despues de hidratar, y la pagina pediria lo que ya tenia en el HTML.
     */
    const debounce = (avisar = false) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (avisar) invalidateSessionData("/api/session/chats");
        refresh.solicitar();
      }, 300);
    };
    retryRef.current = debounce;
    const unregister = [
      controller.registrar(`chat-unread-buyer:${userId}`, ({ vigente }) => {
        scopes.set(`chat-unread-buyer:${userId}`, vigente);
        return supabase
        .channel(`chat-unread-buyer:${userId}`)
        .on("postgres_changes", { event: "*", schema: "public", table: "chats", filter: `comprador_id=eq.${userId}` },
          () => { if (vigente()) debounce(true); })
        .subscribe((status) => {
          if (!vigente()) return;
          if (status === "SUBSCRIBED") debounce();
          else pending();
        });
      }, pending),
      controller.registrar(`chat-unread-seller:${userId}`, ({ vigente }) => {
        scopes.set(`chat-unread-seller:${userId}`, vigente);
        return supabase
        .channel(`chat-unread-seller:${userId}`)
        .on("postgres_changes", { event: "*", schema: "public", table: "chats", filter: `vendedor_id=eq.${userId}` },
          () => { if (vigente()) debounce(true); })
        .subscribe((status) => {
          if (!vigente()) return;
          if (status === "SUBSCRIBED") debounce();
          else pending();
        });
      }, pending),
      // getTotalUnreadChats suma los de WhatsApp. Si este canal falla el conteo no
      // queda pendiente: los chats se siguen escuchando.
      ...(BANDEJA_WHATSAPP_ACTIVA ? [controller.registrar(`chat-unread-whatsapp:${userId}`, ({ vigente }) => supabase
        .channel(`chat-unread-whatsapp:${userId}`)
        .on("postgres_changes", { event: "*", schema: "public", table: "conversaciones_whatsapp", filter: `negocio_id=eq.${userId}` },
          () => { if (vigente()) debounce(true); })
        .subscribe((status) => { if (vigente() && status === "SUBSCRIBED") debounce(); }))] : []),
    ];
    return () => {
      disposed = true;
      revision++;
      clearTimeout(timer);
      refresh.cancelar();
      retryRef.current = () => {};
      unregister.forEach((remove) => remove());
    };
  }, [userId, initialCount]);

  return {
    count: value.userId === userId ? value.count : initialCount,
    pending: value.userId !== userId || value.pending,
    retry,
  };
}
