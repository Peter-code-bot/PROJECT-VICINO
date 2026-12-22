/**
 * Borrar la cuenta no se deshace, asi que no basta con traer una sesion
 * abierta: la persona tuvo que identificarse hace poco.
 *
 * El token trae en `amr` con que se identifico y a que hora. Auth apunta esa
 * hora al ABRIR la sesion y no la mueve al refrescarla: un token de hace un
 * minuto en una sesion de hace un mes sigue diciendo "hace un mes".
 *
 * Aqui no se comprueba la firma: quien llama ya paso el token por getUser().
 *
 * La web adelanta la misma regla en apps/web/lib/auth/identidad-reciente.ts
 * (esta funcion se despliega sola y no puede importar de alla). Las compara
 * scripts/test-delete-account-identidad.ts: se cambian juntas.
 */

/** Cuanto vale una identificacion, en segundos. */
export const VIGENCIA_IDENTIDAD_S = 600;

/** Diferencia de reloj que se perdona entre Auth y este servidor. */
const HOLGURA_RELOJ_S = 60;

/**
 * Lo que demuestra quien es la persona. Lista cerrada: un segundo factor, un
 * cambio de correo o un refresco los puede hacer cualquiera con la sesion ya
 * abierta. Si algun dia se activa la entrada por telefono, revisarla: "otp" no
 * distingue un codigo de correo de uno de SMS.
 */
const IDENTIFICACIONES: ReadonlySet<string> = new Set([
  "password",
  "otp",
  "magiclink",
  "oauth",
  "recovery",
  "email/signup",
]);

function contenidoDelToken(token: string): unknown {
  const partes = token.split(".");
  if (partes.length !== 3) return null;
  try {
    const base64 = partes[1].replace(/-/g, "+").replace(/_/g, "/");
    const binario = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
    const bytes = Uint8Array.from(binario, (letra) => letra.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}

/** ¿El token es de alguien que se identifico hace diez minutos o menos? */
export function identidadReciente(token: string, ahoraMs: number = Date.now()): boolean {
  const amr = (contenidoDelToken(token) as { amr?: unknown } | null)?.amr;
  if (!Array.isArray(amr)) return false;
  return amr.some((entrada: unknown) => {
    const { method, timestamp } = (entrada ?? {}) as { method?: unknown; timestamp?: unknown };
    if (typeof method !== "string" || !IDENTIFICACIONES.has(method)) return false;
    if (typeof timestamp !== "number" || !Number.isFinite(timestamp)) return false;
    const edad = Math.floor(ahoraMs / 1000) - timestamp;
    return edad >= -HOLGURA_RELOJ_S && edad <= VIGENCIA_IDENTIDAD_S;
  });
}
