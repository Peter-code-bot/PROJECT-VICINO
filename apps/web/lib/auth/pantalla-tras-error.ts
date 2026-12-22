import { destinoCallbackSeguro, destinoTrasErrorAuth } from "./destino-seguro";
import { ENLACE_VENCIDO } from "./mensaje-error-login";

/** Al canjear el codigo de un correo que ya se abrio: vencio o ya se uso. */
const CANJE_VENCIDO: ReadonlySet<string> = new Set([
  "flow_state_expired",
  "flow_state_not_found",
  "flow_state_already_used",
]);

/** La palabra de cada proveedor cuando la persona cancela: primero la de Google, luego la de Apple. */
export const CANCELACIONES: ReadonlySet<string> = new Set(["access_denied", "user_cancelled_authorize"]);

/**
 * A que pantalla va quien vuelve de Supabase Auth con un error. La comparten la
 * ruta de regreso de la web y el oyente de la app.
 *
 * Un enlace del correo que vencio o ya se uso vuelve con `access_denied`, igual
 * que quien cancela con Google: lo que los distingue es `error_code`,
 * que quien cancela no trae. Si el enlace era para la contraseña, va a la
 * pantalla donde se pide otro. A esa pantalla se llega tambien con la sesion
 * abierta; de /login, el proxy echa a quien ya entro.
 *
 * `errorCode` solo elige entre pantallas y motivos fijos: no viaja ni se pinta.
 */
export function pantallaTrasErrorAuth(next: unknown, error: string, errorCode?: string | null): string {
  const esRecuperacion = destinoCallbackSeguro(next).startsWith("/reset-password?");
  const destino = encodeURIComponent(destinoTrasErrorAuth(next));

  if (errorCode === "otp_expired" || (esRecuperacion && errorCode && CANJE_VENCIDO.has(errorCode))) {
    return `${esRecuperacion ? "/forgot-password" : "/login"}?error=${ENLACE_VENCIDO}&next=${destino}`;
  }
  const motivo = CANCELACIONES.has(error) ? "access_denied" : encodeURIComponent(error);
  return `/login?error=${errorCode ? "auth_callback_failed" : motivo}&next=${destino}`;
}
