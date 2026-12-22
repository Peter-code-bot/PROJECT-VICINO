/**
 * ¿Hace cuanto, y con que, se identifico quien trae esta sesion?
 *
 * Para borrar la cuenta manda la Edge Function, que tiene su propia copia de la
 * regla (supabase/functions/delete-account/identidad.ts). Aqui se adelanta,
 * para pedir la identificacion antes de llamarla. Se cambian juntas:
 * scripts/test-delete-account-identidad.ts las compara.
 *
 * Nada de esto comprueba la firma del token: quien llama lo hace antes, con
 * getUser().
 */

/** Cuanto vale una identificacion para borrar la cuenta, en segundos. */
export const VIGENCIA_IDENTIDAD_S = 600;
/** Cuanto tiempo hay para escribir la contrasena nueva tras abrir el correo. */
export const VIGENCIA_RECUPERACION_S = 1800;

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

/** Lo que solo se consigue abriendo el correo de la cuenta. */
const POR_CORREO: ReadonlySet<string> = new Set(["otp", "magiclink", "recovery"]);

function contenidoDelToken(token: string): unknown {
  const partes = token.split(".");
  const cuerpo = partes[1];
  if (partes.length !== 3 || cuerpo === undefined) return null;
  try {
    const base64 = cuerpo.replace(/-/g, "+").replace(/_/g, "/");
    const binario = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
    const bytes = Uint8Array.from(binario, (letra) => letra.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}

function identificadoCon(
  token: string,
  metodos: ReadonlySet<string>,
  vigencia: number,
  ahoraMs: number,
): boolean {
  const amr = (contenidoDelToken(token) as { amr?: unknown } | null)?.amr;
  if (!Array.isArray(amr)) return false;
  return amr.some((entrada: unknown) => {
    const { method, timestamp } = (entrada ?? {}) as { method?: unknown; timestamp?: unknown };
    if (typeof method !== "string" || !metodos.has(method)) return false;
    if (typeof timestamp !== "number" || !Number.isFinite(timestamp)) return false;
    const edad = Math.floor(ahoraMs / 1000) - timestamp;
    return edad >= -HOLGURA_RELOJ_S && edad <= vigencia;
  });
}

/** ¿La sesion es de alguien que se identifico hace diez minutos o menos? */
export function identidadReciente(token: string, ahoraMs: number = Date.now()): boolean {
  return identificadoCon(token, IDENTIFICACIONES, VIGENCIA_IDENTIDAD_S, ahoraMs);
}

/** ¿La sesion se abrio desde el correo de la cuenta, hace media hora o menos? */
export function recuperacionReciente(token: string, ahoraMs: number = Date.now()): boolean {
  return identificadoCon(token, POR_CORREO, VIGENCIA_RECUPERACION_S, ahoraMs);
}

export type ProveedorIdentidad = "google" | "apple";

/** Lo que la persona escribe para confirmar que es ella. */
export type Credencial = { contrasena: string } | { codigo: string };

/** Con que puede identificarse una cuenta para confirmar que es ella. */
export interface MetodosDeIdentidad {
  contrasena: boolean;
  proveedores: ProveedorIdentidad[];
  correo: string | null;
  /** Correo oculto de Apple: el mensaje con el codigo puede no llegarle. */
  correoOculto: boolean;
}

/**
 * A donde vuelve quien sale a identificarse en medio de una baja. Lleva la
 * cuenta que iba a borrar: si regresa con otra, no se abre la baja de esa.
 */
export function rutaParaTerminarBaja(userId: string, pantalla = "/configuracion"): string {
  return `${pantalla}?eliminar=${encodeURIComponent(userId)}`;
}

const PROVEEDORES: readonly ProveedorIdentidad[] = ["google", "apple"];

/**
 * Lo que se le ofrece a cada cuenta. Quien no entro con Google ni con Apple
 * tiene contrasena, aunque Auth no lo diga: hay cuentas sin proveedor apuntado.
 */
export function metodosDeIdentidad(usuario: {
  email?: string | null;
  app_metadata?: Record<string, unknown> | null;
}): MetodosDeIdentidad {
  const { provider, providers } = usuario.app_metadata ?? {};
  const apuntados = new Set<unknown>(Array.isArray(providers) ? providers : [provider]);
  const proveedores = PROVEEDORES.filter((proveedor) => apuntados.has(proveedor));
  const correo = usuario.email || null;
  return {
    contrasena: apuntados.has("email") || proveedores.length === 0,
    proveedores,
    correo,
    correoOculto: correo?.toLowerCase().endsWith("@privaterelay.appleid.com") ?? false,
  };
}
