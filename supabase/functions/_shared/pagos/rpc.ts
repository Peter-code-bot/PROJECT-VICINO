// ClienteRpc sobre cualquier funcion con la forma de `supabase.rpc` (devuelve
// `{data, error}`). Modulo puro: supabase.ts le pasa el cliente de verdad y las
// pruebas uno falso.
import { errorInterno, traducirErrorRpc } from "./errores.ts";
import { type ClienteRpc, ErrorPagos } from "./tipos.ts";

export type RpcCrudo = (
  funcion: string,
  args: Record<string, unknown>,
) => PromiseLike<{ data: unknown; error: { code?: string; hint?: string | null } | null }>;

export function clienteRpcDe(rpc: RpcCrudo): ClienteRpc {
  return {
    async llamar<T>(funcion: string, args: Record<string, unknown> = {}): Promise<T> {
      let r: Awaited<ReturnType<RpcCrudo>>;
      try {
        r = await rpc(funcion, args);
      } catch (e) {
        if (e instanceof ErrorPagos) throw e;
        // Red o cliente caido: sin el texto del error, que puede traer datos.
        throw errorInterno();
      }
      if (r.error) throw traducirErrorRpc(r.error);
      return r.data as T;
    },
  };
}
