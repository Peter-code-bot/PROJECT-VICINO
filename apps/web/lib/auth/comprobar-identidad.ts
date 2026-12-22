/**
 * Comprueba la contraseña o el codigo de quien YA tiene la sesion abierta, para
 * confirmar que es la misma persona.
 *
 * Lo hace con un cliente de un solo uso, que no guarda nada: la sesion del
 * navegador y la lista de cuentas guardadas no cambian. Lo que sale de aqui es
 * el token de esa identificacion recien hecha, que quien llama usa y cierra.
 */
import "server-only";

import { createClient } from "@supabase/supabase-js";
import type { Credencial } from "@/lib/auth/identidad-reciente";
import type { Database } from "@/types/database.types";

export type ResultadoIdentidad =
  | { ok: true; token: string; cerrar: () => Promise<void> }
  | { ok: false; motivo: "incorrecta" }
  | { ok: false; motivo: "limite" }
  | { ok: false; motivo: "no_disponible"; error: Error };

/** Lo que contesta Auth cuando la contraseña o el codigo no son los buenos. */
const CREDENCIAL_EQUIVOCADA: ReadonlySet<string> = new Set(["invalid_credentials", "otp_expired"]);

export async function comprobarIdentidad(
  usuario: { id: string; correo: string },
  credencial: Credencial,
): Promise<ResultadoIdentidad> {
  const { auth } = createClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } },
  );

  const { data, error } =
    "contrasena" in credencial
      ? await auth.signInWithPassword({ email: usuario.correo, password: credencial.contrasena })
      : await auth.verifyOtp({ email: usuario.correo, token: credencial.codigo, type: "email" });

  if (error) {
    if (CREDENCIAL_EQUIVOCADA.has(error.code ?? "")) return { ok: false, motivo: "incorrecta" };
    if (error.status === 429) return { ok: false, motivo: "limite" };
    return { ok: false, motivo: "no_disponible", error };
  }
  if (!data.session) {
    return { ok: false, motivo: "no_disponible", error: new Error("Auth comprobo la identidad y no dio sesion") };
  }

  const cerrar = async (): Promise<void> => {
    const { error: errorAlCerrar } = await auth.signOut({ scope: "local" });
    if (errorAlCerrar) throw errorAlCerrar;
  };
  if (data.user?.id !== usuario.id) {
    await cerrar();
    return { ok: false, motivo: "incorrecta" };
  }
  return { ok: true, token: data.session.access_token, cerrar };
}
