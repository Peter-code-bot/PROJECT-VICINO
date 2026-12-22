/**
 * Lee un claim del access token SIN verificar la firma: aqui no se decide
 * nada de seguridad con el, solo si dos tokens pertenecen a la misma sesion
 * de GoTrue (`session_id`), para revocar la que queda huerfana cuando una
 * cuenta que ya estaba en la boveda vuelve a entrar por /login.
 */
export function sessionIdDeJwt(token: string): string | null {
  const sessionId = claimsDeJwt(token)?.session_id;
  return typeof sessionId === "string" && sessionId ? sessionId : null;
}

/** Claim `exp` (segundos desde epoch) sin verificar la firma; null si falta o no es un numero finito. */
export function expDeJwt(token: string): number | null {
  const exp = claimsDeJwt(token)?.exp;
  return typeof exp === "number" && Number.isFinite(exp) ? exp : null;
}

/** Claim `aal`: "aal2" si esa sesion ya puso el codigo de su segundo factor. Sin verificar la firma: solo decide que pantalla toca. */
export function aalDeJwt(token: string): string | null {
  const aal = claimsDeJwt(token)?.aal;
  return typeof aal === "string" && aal ? aal : null;
}

function claimsDeJwt(token: string): Record<string, unknown> | null {
  const partes = token.split(".");
  const cuerpo = partes[1];
  if (partes.length !== 3 || !cuerpo) return null;
  try {
    const base64 = cuerpo.replace(/-/g, "+").replace(/_/g, "/");
    const relleno = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    const claims: unknown = JSON.parse(decodificarBase64(relleno));
    return claims && typeof claims === "object" ? (claims as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function decodificarBase64(valor: string): string {
  if (typeof atob === "function") {
    const binario = atob(valor);
    const bytes = Uint8Array.from(binario, (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  }
  return Buffer.from(valor, "base64").toString("utf8");
}
