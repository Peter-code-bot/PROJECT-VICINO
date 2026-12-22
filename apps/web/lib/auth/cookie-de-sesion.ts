/**
 * La cookie donde @supabase/ssr guarda la sesión: `sb-<proyecto>-auth-token`, o
 * en trozos `.0`, `.1`… si no cabe en una. No la confunde con la de
 * `-code-verifier`, que es de un inicio con Google o Apple a medias.
 */
const SESION = /(?:^|;\s*)sb-[^=;]+-auth-token(?:\.\d+)?=[^;\s]/;

/** Si esas cookies (`document.cookie`) llevan una sesión. No dice si Auth la acepta. */
export function hayCookieDeSesion(cookies: string): boolean {
  return SESION.test(cookies);
}
