"use client";

/**
 * La cuenta con la que esta abierto un chat (D10 de
 * openspec/changes/chat-multicuentas/design.md).
 *
 * Sin proveedor, useCuentaDelChat() da null y ChatWindow sigue como siempre:
 * el cliente del navegador y las acciones de servidor de la cuenta activa. El
 * chat de otra cuenta monta el proveedor con el cliente, las acciones y el
 * acuse de lectura de esa cuenta.
 */
import { createContext, useContext, type JSX, type ReactNode } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { AccionesDelChat } from "@/lib/chat/acciones-de-otra-cuenta";
import type { Database } from "@/types/database.types";

export interface CuentaDelChat {
  userId: string;
  /** Como se muestra la cuenta (nombreVisible): «Respondes como <nombre>». */
  nombre: string;
  foto: string | null;
  esOtraCuenta: boolean;
  supabase: SupabaseClient<Database>;
  acciones: AccionesDelChat;
  /** El acuse de lectura de la cuenta. useVisibleChatRead lo llama suelto, sin `this`. */
  leer(chatId: string, signal: AbortSignal): Promise<boolean>;
  /** Abre la hoja «Cambia a <nombre> para hacer esto». */
  pedirCambio(): void;
}

const ContextoCuentaDelChat = createContext<CuentaDelChat | null>(null);

export function CuentaDelChatProvider({ value, children }: { value: CuentaDelChat; children: ReactNode }): JSX.Element {
  return <ContextoCuentaDelChat.Provider value={value}>{children}</ContextoCuentaDelChat.Provider>;
}

/** null = el chat de la cuenta activa, igual que hoy. */
export function useCuentaDelChat(): CuentaDelChat | null {
  return useContext(ContextoCuentaDelChat);
}
