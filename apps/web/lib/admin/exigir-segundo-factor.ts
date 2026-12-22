import "server-only";

/**
 * Segundo factor en las acciones delicadas del panel: roles, suspender o
 * restaurar cuentas, denuncias ante la autoridad y disputas.
 *
 * Se pide además de lo que ya pedía cada acción (el rol y, donde la había, la
 * clave de seguridad del panel) y se comprueba justo después del rol: una
 * sesión sin segundo factor no llega a probar la clave.
 *
 * La base vuelve a pedirlo por su cuenta
 * (supabase/migrations/20261223100000_segundo_factor_acciones_admin.sql). Con
 * los roles no puede, porque los cambia service_role y no ve la sesión del
 * admin: ahí la única comprobación es esta.
 */

/** El enlace con ese texto lo pinta components/admin/aviso-segundo-factor.tsx en las páginas de esas acciones. */
export const MENSAJE_SEGUNDO_FACTOR =
  "Esta acción pide tu segundo factor. Recarga la página, pulsa «Verificar con segundo factor» y vuelve a intentarlo.";

/** El HINT con el que la base rechaza una sesión que no es aal2. */
const PISTA_DE_LA_BASE = "segundo_factor";

export type ResultadoSegundoFactor = { ok: true } | { ok: false; error: string };

interface ClienteConNivel {
  auth: {
    mfa: {
      getAuthenticatorAssuranceLevel: () => Promise<{
        data: { currentLevel: string | null } | null;
        error: unknown;
      }>;
    };
  };
}

/**
 * true solo si la sesión de esta petición es aal2. Ante cualquier duda, false.
 *
 * El nivel sale del token de la sesión, sin ir a la red ni comprobar la firma:
 * llámala siempre después de validar ese mismo token con `auth.getUser()`, que
 * es lo que hacen requireAdmin y las guardas de página.
 */
export async function sesionConSegundoFactor(supabase: ClienteConNivel): Promise<boolean> {
  try {
    const { data, error } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    return !error && data?.currentLevel === "aal2";
  } catch {
    return false;
  }
}

export async function exigirSegundoFactor(supabase: ClienteConNivel): Promise<ResultadoSegundoFactor> {
  return (await sesionConSegundoFactor(supabase)) ? { ok: true } : { ok: false, error: MENSAJE_SEGUNDO_FACTOR };
}

/** El aviso para la persona si la base rechazó por falta de segundo factor; null si el error es otro. */
export function avisoDeSegundoFactor(error: { hint?: string | null } | null | undefined): string | null {
  return error?.hint === PISTA_DE_LA_BASE ? MENSAJE_SEGUNDO_FACTOR : null;
}
