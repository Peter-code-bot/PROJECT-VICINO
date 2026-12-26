import { createClient } from "@/lib/supabase/client";
import { loginPara, requiereSesion } from "./acceso-invitado";
import { recordarCierrePorFuera } from "./aviso-de-cierre";
import { conTope } from "./con-tope";
import { esFaltaDeSesion } from "./falta-de-sesion";

const ESPERA_MS = 5_000;

/**
 * Para después de que algo falló: ¿fue porque la sesión se cerró? Solo contesta que sí
 * si Auth lo dice; sin red o sin respuesta, no. Nunca lanza.
 */
export async function seCerroLaSesion(): Promise<boolean> {
  try {
    const { error } = await conTope(createClient().auth.getUser(), ESPERA_MS);
    return !!error && esFaltaDeSesion(error);
  } catch {
    return false;
  }
}

/**
 * Va a entrar y regresa a esta misma pantalla. Si la pantalla pide sesión, se reemplaza
 * en el historial: detrás de la que se abre al entrar quedaría ella misma, repetida.
 */
export function irAEntrar(): void {
  const aqui = window.location.pathname + window.location.search;
  recordarCierrePorFuera();
  if (requiereSesion(aqui)) window.location.replace(loginPara(aqui));
  else window.location.assign(loginPara(aqui));
}
