import "server-only";
import * as Sentry from "@sentry/nextjs";

/**
 * Segundo factor en las acciones delicadas del panel: roles, suspender o
 * restaurar cuentas, denuncias ante la autoridad y disputas.
 *
 * Se pide además de lo que ya pedía cada acción (el rol y, donde la había, la
 * clave de seguridad del panel) y se comprueba justo después del rol: una
 * sesión sin segundo factor no llega a probar la clave.
 *
 * SOLO SE EXIGE CON EL INTERRUPTOR PRENDIDO, y nace apagado. Vive en la base:
 * cómo se prende y se apaga, y por qué no se deja prender mientras a un admin le
 * falte su segundo factor, está en
 * supabase/migrations/20261223100000_segundo_factor_acciones_admin.sql. Apagado,
 * o antes de aplicar esa migración, el panel funciona como siempre.
 *
 * La base vuelve a pedirlo por su cuenta, con el mismo interruptor. Con los
 * roles no puede, porque los cambia service_role y no ve la sesión del admin:
 * ahí la única comprobación es esta.
 */

/** El enlace con ese texto lo pinta components/admin/aviso-segundo-factor.tsx en las páginas de esas acciones. */
export const MENSAJE_SEGUNDO_FACTOR =
  "Esta acción pide tu segundo factor. Recarga la página, pulsa «Verificar con segundo factor» y vuelve a intentarlo.";

const MENSAJE_SIN_COMPROBAR = "No pudimos comprobar si esta acción pide tu segundo factor. Inténtalo de nuevo.";

/** El HINT con el que la base rechaza una sesión que no es aal2. */
const PISTA_DE_LA_BASE = "segundo_factor";

/** La base no tiene el interruptor: PostgREST no conoce la función, o la recuerda y ya no está. */
const SIN_INTERRUPTOR: ReadonlySet<string | undefined> = new Set(["PGRST202", "42883"]);

export type ResultadoSegundoFactor = { ok: true } | { ok: false; error: string };

interface ClienteDeSesion {
  auth: {
    mfa: {
      getAuthenticatorAssuranceLevel: () => Promise<{
        data: { currentLevel: string | null } | null;
        error: unknown;
      }>;
    };
  };
  /** Un método, no una propiedad: así vale el cliente tipado, que solo admite los nombres de database.types.ts. */
  rpc(funcion: string): PromiseLike<{ data: unknown; error: { code?: string } | null }>;
}

/**
 * true solo si la sesión de esta petición es aal2. Ante cualquier duda, false.
 *
 * El nivel sale del token de la sesión, sin ir a la red ni comprobar la firma:
 * llámala siempre después de validar ese mismo token con `auth.getUser()`, que
 * es lo que hacen requireAdmin y las guardas de página.
 */
async function sesionConSegundoFactor(supabase: ClienteDeSesion): Promise<boolean> {
  try {
    const { data, error } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    return !error && data?.currentLevel === "aal2";
  } catch {
    return false;
  }
}

/** Cómo está el interruptor; null si no se pudo saber. */
async function seExige(supabase: ClienteDeSesion): Promise<boolean | null> {
  let motivo: string;
  try {
    const { data, error } = await supabase.rpc("segundo_factor_exigido");
    if (SIN_INTERRUPTOR.has(error?.code)) return false;
    if (!error && typeof data === "boolean") return data;
    motivo = error ? error.code || "sin codigo" : "respuesta inesperada";
  } catch (error) {
    motivo = error instanceof Error ? error.name : "desconocido";
  }
  Sentry.captureMessage("Segundo factor: no se pudo leer si se exige", { level: "error", tags: { motivo } });
  return null;
}

/**
 * Deja pasar a una sesión con segundo factor y, si hoy no se exige, a cualquiera.
 * Si no se puede saber si se exige, no pasa: se explica y se reintenta.
 */
export async function exigirSegundoFactor(supabase: ClienteDeSesion): Promise<ResultadoSegundoFactor> {
  if (await sesionConSegundoFactor(supabase)) return { ok: true };
  const exigido = await seExige(supabase);
  if (exigido === false) return { ok: true };
  return { ok: false, error: exigido ? MENSAJE_SEGUNDO_FACTOR : MENSAJE_SIN_COMPROBAR };
}

/** true si a esta sesión le falta el segundo factor y hoy se exige: la página avisa antes de que alguien escriba nada. */
export async function faltaSegundoFactor(supabase: ClienteDeSesion): Promise<boolean> {
  return !(await sesionConSegundoFactor(supabase)) && (await seExige(supabase)) === true;
}

/** El aviso para la persona si la base rechazó por falta de segundo factor; null si el error es otro. */
export function avisoDeSegundoFactor(error: { hint?: string | null } | null | undefined): string | null {
  return error?.hint === PISTA_DE_LA_BASE ? MENSAJE_SEGUNDO_FACTOR : null;
}
