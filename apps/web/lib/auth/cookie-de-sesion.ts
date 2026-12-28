import { parseCookieHeader, stringFromBase64URL } from "@supabase/ssr";

/**
 * La cookie donde @supabase/ssr guarda la sesión: `sb-<proyecto>-auth-token`, o
 * en trozos `.0`, `.1`… si no cabe en una. No la confunde con la de
 * `-code-verifier`, que es de un inicio con Google o Apple a medias.
 */
const SESION = /(?:^|;\s*)sb-[^=;]+-auth-token(?:\.\d+)?=[^;\s]/;
/** Como marca @supabase/ssr lo que guarda codificado. */
const EN_BASE64 = "base64-";

/** Si esas cookies (`document.cookie`) llevan una sesión. No dice si Auth la acepta. */
export function hayCookieDeSesion(cookies: string): boolean {
  return SESION.test(cookies);
}

/**
 * Si la sesión de esas cookies es de ESA cuenta. Con dos pestañas puede ser de otra. Lo que no se
 * puede leer no cuenta como suyo.
 */
export function cookieDeSesionEsDe(cookies: string, userId: string): boolean {
  const valores = new Map(parseCookieHeader(cookies).map(({ name, value }) => [name, value ?? ""]));
  const claves = new Set([...valores.keys()].flatMap((nombre) => /^(sb-.+-auth-token)(?:\.\d+)?$/.exec(nombre)?.[1] ?? []));
  return [...claves].some((clave) => {
    let valor = valores.get(clave) ?? "";
    if (!valor) for (let i = 0; valores.get(`${clave}.${i}`); i += 1) valor += valores.get(`${clave}.${i}`);
    try {
      const texto = valor.startsWith(EN_BASE64) ? stringFromBase64URL(valor.slice(EN_BASE64.length)) : valor;
      return (JSON.parse(texto) as { user?: { id?: unknown } } | null)?.user?.id === userId;
    } catch {
      return false;
    }
  });
}
