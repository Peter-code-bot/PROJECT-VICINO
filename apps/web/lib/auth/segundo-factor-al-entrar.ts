import { aalDeJwt } from "../cuentas/jwt";
import { destinoCallbackSeguro } from "./destino-seguro";

/**
 * El código del segundo factor, al terminar de entrar.
 *
 * Supabase corta a los 15 minutos la sesión de una cuenta con segundo factor
 * que no ha puesto su código. Por eso las tres puertas (correo y contraseña, y
 * el regreso de Google, Apple o un correo en la web y en la app) y pasar a una
 * cuenta guardada en el teléfono llevan antes a esta pantalla, y de ahí a donde
 * se iba.
 *
 * Fuera de /admin: quien deja de ser admin puede conservar su factor.
 */
export const RUTA_DEL_CODIGO = "/segundo-factor";

interface RespuestaAlEntrar {
  session?: {
    access_token: string;
    user?: { factors?: ReadonlyArray<{ status: string }> } | null;
  } | null;
}

/**
 * La regla de `mfa.getAuthenticatorAssuranceLevel()` (aal1, y podría ser aal2)
 * sobre lo que Supabase acaba de contestar: así nadie más paga otra llamada.
 */
export function faltaElCodigo(respuesta: RespuestaAlEntrar | null | undefined): boolean {
  const sesion = respuesta?.session;
  if (!sesion?.user?.factors?.some(({ status }) => status === "verified")) return false;
  return aalDeJwt(sesion.access_token) === "aal1";
}

/** A dónde se iba. Si apunta a esta misma pantalla, cuenta el destino que llevaba dentro. */
export function destinoTrasElCodigo(next: unknown): string {
  const destino = destinoCallbackSeguro(next);
  const { pathname, searchParams } = new URL(destino, "https://vicino.invalid");
  return pathname === RUTA_DEL_CODIGO ? destinoTrasElCodigo(searchParams.get("next")) : destino;
}

export function rutaDelCodigo(next: unknown): string {
  return `${RUTA_DEL_CODIGO}?next=${encodeURIComponent(destinoTrasElCodigo(next))}`;
}
