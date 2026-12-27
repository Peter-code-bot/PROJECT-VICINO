// Clientes de Supabase para las funciones de pagos (solo Deno), con el patron
// de supabase/functions/delete-account/index.ts (SUPABASE_URL,
// SB_PUBLISHABLE_KEY, SB_SECRET_KEY). Version fijada:
// @supabase/supabase-js@2.99.3 (la del lockfile del repo).
import { createClient } from "npm:@supabase/supabase-js@2.99.3";

import { bearer } from "./http.ts";
import { clienteRpcDe } from "./rpc.ts";
import { type ClienteRpc, ErrorPagos, type UsuarioPeticion } from "./tipos.ts";

function entorno(nombre: string): string {
  const v = Deno.env.get(nombre);
  if (!v) throw new Error(`config_incompleta:${nombre}`);
  return v;
}

const SIN_SESION = { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false } as const;

const conLlaveDeServicio = () => createClient(entorno("SUPABASE_URL"), entorno("SB_SECRET_KEY"), { auth: SIN_SESION });

/** Cliente con la llave de servicio: solo para los RPC de servicio. */
export function clienteServicio(): ClienteRpc {
  const cliente = conLlaveDeServicio();
  return clienteRpcDe((funcion, args) => cliente.rpc(funcion, args));
}

/**
 * Si a quien vende la detuvo la pausa general. El motivo de una cuenta detenida no lo ve su dueño: de aqui sale solo si
 * es ese. Sin poder leerlo, contesta que no.
 */
export async function enPausaGeneral(vendedorId: string): Promise<boolean> {
  const { data } = await conLlaveDeServicio()
    .from("pagos_cuentas_vendedor")
    .select("suspendida_motivo")
    .eq("user_id", vendedorId)
    .maybeSingle();
  return data?.suspendida_motivo === "pausa_general";
}

/**
 * Quien llama, por su JWT, y un cliente con ese JWT para los RPC de cliente
 * (asi `auth.uid()` es esa persona). `null` sin sesion valida.
 */
export async function usuarioDePeticion(req: Request): Promise<UsuarioPeticion | null> {
  const jwt = bearer(req);
  if (jwt === null) return null;
  const cliente = createClient(entorno("SUPABASE_URL"), entorno("SB_PUBLISHABLE_KEY"), {
    global: { headers: { Authorization: `Bearer ${jwt}` } },
    auth: SIN_SESION,
  });
  const { data, error } = await cliente.auth.getUser(jwt);
  if (error) {
    // Auth caido no es una sesion vencida.
    if (typeof error.status === "number" && error.status >= 500) throw new ErrorPagos("error_interno", 500);
    return null;
  }
  if (!data.user) return null;
  return { id: data.user.id, rpc: clienteRpcDe((funcion, args) => cliente.rpc(funcion, args)) };
}
