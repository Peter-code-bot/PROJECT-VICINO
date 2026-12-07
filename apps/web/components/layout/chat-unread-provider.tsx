"use client";

import { createContext, useContext, type ReactNode } from "react";
import { useChatUnreadCount } from "@/hooks/use-chat-unread-count";
import { NoLeidosCuentasContext, useNoLeidosCuentas } from "@/hooks/use-no-leidos-cuentas";

const ChatUnreadContext = createContext(0);

/**
 * El globo de Chat: los no leidos de la cuenta activa mas los de las cuentas
 * dormidas del telefono (D14 de openspec/changes/chat-multicuentas/design.md).
 * Tambien reparte el conteo de cada dormida (useNoLeidosPorCuenta), que pinta
 * la hoja «Cuentas». Con el interruptor apagado las dormidas no suman nada.
 */
export function ChatUnreadProvider({
  userId,
  initialCount,
  children,
}: {
  userId: string;
  initialCount: number;
  children: ReactNode;
}) {
  const { count } = useChatUnreadCount(userId, initialCount);
  const dormidas = useNoLeidosCuentas(userId);
  const total = [...dormidas.porCuenta.values()].reduce((suma, n) => suma + n, count);
  return (
    <ChatUnreadContext.Provider value={total}>
      <NoLeidosCuentasContext.Provider value={dormidas}>
        {children}
      </NoLeidosCuentasContext.Provider>
    </ChatUnreadContext.Provider>
  );
}

/** Los no leidos de la cuenta activa mas los de las dormidas. */
export function useChatUnread(): number {
  return useContext(ChatUnreadContext);
}
