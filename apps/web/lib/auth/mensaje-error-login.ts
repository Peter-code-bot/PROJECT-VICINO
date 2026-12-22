const MENSAJE_CALLBACK_FALLBACK = "No pudimos completar tu inicio de sesión. Intenta de nuevo.";

/** El motivo de un enlace del correo que vencio o ya se uso (ver pantalla-tras-error.ts). */
export const ENLACE_VENCIDO = "enlace_vencido";

/** Un `Map` y no un objeto: el motivo viene de la direccion, y un objeto tambien contesta a `constructor`. */
const MENSAJES_ERROR_LOGIN: ReadonlyMap<string, string> = new Map([
  ["too_many_requests", "Demasiados intentos en poco tiempo. Espera un momento antes de volver a intentar."],
  ["access_denied", "Cancelaste el inicio de sesión o el proveedor denegó el acceso."],
  ["auth_callback_failed", MENSAJE_CALLBACK_FALLBACK],
  [ENLACE_VENCIDO, "Ese enlace venció o ya se usó. Inicia sesión; si falta confirmar tu correo, ahí mismo podrás pedir un código."],
]);

/**
 * Mapeo cerrado de codigos `?error=` en `/login` para no reflejar texto
 * arbitrario enviado en la query string.
 */
export function mensajeErrorDeLogin(codigo: string | null | undefined): string {
  const limpio = typeof codigo === "string" ? codigo.trim() : "";
  if (!limpio) return "";
  return MENSAJES_ERROR_LOGIN.get(limpio) ?? MENSAJE_CALLBACK_FALLBACK;
}
