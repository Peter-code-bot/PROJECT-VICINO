/**
 * Con quien responde el chat de la cuenta activa («Respondes como <A>»). Lo
 * usa app/(marketplace)/chat/[id]/chat-window.tsx; sin React, para probarlo
 * con node:test.
 */
import type { Cuenta } from "@/lib/cuentas/boveda";
import { nombreVisible } from "@/lib/cuentas/cambio";
import { bandejaUnificadaActiva } from "./bandeja-unificada";
import { cuentasParaVivo } from "./vivo-de-cuenta";

/**
 * Solo con la bandeja unificada encendida y otra cuenta guardada en el
 * telefono. El nombre sale de la boveda, como en la hoja «Cuentas»; si la
 * activa no esta guardada no hay nombre que dar y no se pinta la linea.
 */
export function nombreDeLaActiva(cuentas: readonly Cuenta[], activa: string): string | null {
  if (cuentasParaVivo(cuentas, activa, bandejaUnificadaActiva()).length === 0) return null;
  const guardada = cuentas.find((c) => c.userId === activa);
  return guardada ? nombreVisible(guardada) : null;
}
