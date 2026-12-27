import { esFaltaDeSesion } from "@/lib/auth/falta-de-sesion";
import { MENSAJE_GENERICO } from "./errores";

/** Que entre, si no hay sesión. Si Auth no contestó no se sabe, y volver a pedirlo puede funcionar. */
export function porQueNoHayUsuario(error: { name: string; status?: number } | null): string {
  return error && !esFaltaDeSesion(error) ? MENSAJE_GENERICO : "Inicia sesión para continuar.";
}
