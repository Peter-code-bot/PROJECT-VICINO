const MENSAJE_CALLBACK_FALLBACK = "No pudimos completar tu inicio de sesion. Intenta de nuevo.";

const MENSAJES_ERROR_LOGIN: Record<string, string> = {
  too_many_requests: "Demasiados intentos en poco tiempo. Espera un momento antes de volver a intentar.",
  access_denied: "Cancelaste el inicio de sesion o el proveedor denego el acceso.",
  auth_callback_failed: MENSAJE_CALLBACK_FALLBACK,
};

/**
 * Mapeo cerrado de codigos `?error=` en `/login` para no reflejar texto
 * arbitrario enviado en la query string.
 */
export function mensajeErrorDeLogin(codigo: string | null | undefined): string {
  const limpio = typeof codigo === "string" ? codigo.trim() : "";
  if (!limpio) return "";
  return MENSAJES_ERROR_LOGIN[limpio] ?? MENSAJE_CALLBACK_FALLBACK;
}
