import { AuthApiError } from "@supabase/supabase-js";

/**
 * true si Auth contestó que no hay sesión: no la hay o ya no vale. Lo demás (sin red,
 * 5xx, 408, 429) no lo dice, y repetir puede funcionar.
 */
export function esFaltaDeSesion(error: { name: string; status?: number }): boolean {
  if (error.name === "AuthSessionMissingError") return true;
  const estado = error.status ?? 0;
  return error instanceof AuthApiError && estado >= 400 && estado < 500 && estado !== 408 && estado !== 429;
}
