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

export type RespuestaRpcFalsa = (args: Record<string, unknown>) => unknown;

/**
 * ClienteRpc en memoria para las pruebas (tsx y Deno): cada funcion responde
 * con lo que devuelve su manejador, o lanza lo que este lance (un ErrorPagos
 * hace las veces de un error del RPC). Una funcion sin manejador lanza.
 */
export function crearRpcFalso(respuestas: Record<string, RespuestaRpcFalsa>): ClienteRpc & {
  readonly llamadas: ReadonlyArray<{ funcion: string; args: Record<string, unknown> }>;
  nombres(): string[];
} {
  const llamadas: Array<{ funcion: string; args: Record<string, unknown> }> = [];
  return {
    llamadas,
    nombres: () => llamadas.map((l) => l.funcion),
    async llamar<T>(funcion: string, args: Record<string, unknown> = {}): Promise<T> {
      llamadas.push({ funcion, args });
      const r = respuestas[funcion];
      if (r === undefined) throw new Error(`rpc falso sin respuesta para ${funcion}`);
      return (await r(args)) as T;
    },
  };
}
