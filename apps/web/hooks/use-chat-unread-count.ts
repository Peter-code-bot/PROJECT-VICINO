"use client";
import { invalidateSessionData } from "@/lib/session-events";

import { useCallback, useEffect, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { canalesGestionados, refrescoCoalescido } from "@/lib/realtime/canales-gestionados";
import { reintentoSolo } from "@/lib/net/reintento-solo";
import { enSegundoPlano } from "@/lib/net/segundo-plano";
import { BANDEJA_META_ACTIVA } from "@/lib/redes/bandera";
import { BANDEJA_WHATSAPP_ACTIVA } from "@/lib/whatsapp/bandera";

const getTotalUnreadChats = enSegundoPlano("getTotalUnreadChats");

/** Lo que getTotalUnreadChats suma ademas de los chats: el nombre de su canal y su tabla. */
const OTRAS_REDES = [
  ...(BANDEJA_WHATSAPP_ACTIVA ? [["whatsapp", "conversaciones_whatsapp"] as const] : []),
  ...(BANDEJA_META_ACTIVA ? [["redes", "conversaciones_meta"] as const] : []),
];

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
    const dejarPendiente = () => setValue((v) => ({ userId, count: v.userId === userId ? v.count : initialCount, pending: true }));
    const pending = () => {
      revision++;
      clearTimeout(timer);
      if (!disposed) dejarPendiente();
    };
    const refresh = refrescoCoalescido(async () => {
      reintento.parar();
      if (![...scopes.values()].some((vigente) => vigente())) return;
      const version = revision;
      const result = await getTotalUnreadChats();
      reintento.exito();
      if (disposed || version !== revision) return;
      if (result.error || result.userId !== userId) { pending(); return; }
      setValue({ userId, count: result.count, pending: false });
    }, () => {
      // Se corto: no hay cambio que esperar, asi que se vuelve a pedir solo. Sin pending(), que
      // quitaria de `timer` un cambio que acaba de llegar.
      dejarPendiente();
      reintento.fallo();
    });
    const reintento = reintentoSolo(() => refresh.solicitar());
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
    // «Cambio todo», sin decir que: al quitar una red con sus conversaciones no llega ningun aviso en vivo.
    const cambioTodo = (event: Event) => { if (!(event as CustomEvent<string | null>).detail) debounce(); };
    window.addEventListener("vicino:data-invalidated", cambioTodo);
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
      // Si uno de estos canales falla el conteo no queda pendiente: los chats se
      // siguen escuchando.
      ...OTRAS_REDES.map(([red, table]) => controller.registrar(`chat-unread-${red}:${userId}`, ({ vigente }) => supabase
        .channel(`chat-unread-${red}:${userId}`)
        .on("postgres_changes", { event: "*", schema: "public", table, filter: `negocio_id=eq.${userId}` },
          () => { if (vigente()) debounce(true); })
        .subscribe((status) => { if (vigente() && status === "SUBSCRIBED") debounce(); }))),
    ];
    return () => {
      disposed = true;
      revision++;
      clearTimeout(timer);
      refresh.cancelar();
      reintento.parar();
      retryRef.current = () => {};
      window.removeEventListener("vicino:data-invalidated", cambioTodo);
      unregister.forEach((remove) => remove());
    };
  }, [userId, initialCount]);

  return {
    count: value.userId === userId ? value.count : initialCount,
    pending: value.userId !== userId || value.pending,
    retry,
  };
}
