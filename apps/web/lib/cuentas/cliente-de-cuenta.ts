/**
 * Un cliente de Supabase por cuenta guardada (dormida), autenticado con el
 * token que entrega el llavero.
 *
 * `accessToken` deja pasar la excepcion del llavero (SesionDeCuentaNoDisponible)
 * y NUNCA devuelve null ni cadena vacia: con eso supabase-js mandaria la
 * peticion con la anon key sola, o sea como anonimo.
 *
 * Con la opcion `accessToken`, supabase-js 2.99.3 desactiva `supabase.auth`
 * (lanza al tocarlo) y no escucha eventos de auth: este cliente no guarda ni
 * refresca sesion, solo pide el token vigente en cada peticion.
 *
 * Este modulo no depende del navegador: los cables reales estan en puertos.ts.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database.types";

export interface DepsClienteDeCuenta {
  url: string;
  anonKey: string;
  /** Token vigente de la cuenta; lanza si no lo hay. Nunca null ni "". */
  token(userId: string): Promise<string>;
  fetch?: typeof fetch;
}

export function crearClienteDeCuenta(userId: string, deps: DepsClienteDeCuenta): SupabaseClient<Database> {
  return createClient<Database>(deps.url, deps.anonKey, {
    accessToken: () => deps.token(userId),
    ...(deps.fetch ? { global: { fetch: deps.fetch } } : {}),
  });
}

export interface RegistroDeClientes {
  /** El cliente de la cuenta (uno solo por cuenta). Lanza si la funcion esta apagada. */
  cliente(userId: string): SupabaseClient<Database>;
  /** Quita los canales, desconecta Realtime y olvida el cliente de la cuenta. */
  soltar(userId: string): void;
  /** Suelta los clientes de las cuentas que ya no estan en `vigentes`. */
  soltarExcepto(vigentes: ReadonlySet<string>): void;
}

export function crearRegistroDeClientes(
  fabrica: (userId: string) => SupabaseClient<Database>,
  activo: () => boolean,
): RegistroDeClientes {
  const clientes = new Map<string, SupabaseClient<Database>>();

  function soltar(userId: string): void {
    const cliente = clientes.get(userId);
    if (!cliente) return;
    clientes.delete(userId);
    // Mejor esfuerzo: la cuenta ya se olvido; un canal que no cierra limpio no
    // debe tumbar a quien suelta. Se cierra el socket pase lo que pase.
    const desconectar = (): void => {
      try {
        cliente.realtime.disconnect();
      } catch {
        // El socket ya estaba cerrado.
      }
    };
    try {
      Promise.resolve(cliente.removeAllChannels()).then(desconectar, desconectar);
    } catch {
      desconectar();
    }
  }

  return {
    cliente(userId) {
      if (!activo()) throw new Error("La bandeja unificada esta apagada");
      let cliente = clientes.get(userId);
      if (!cliente) {
        cliente = fabrica(userId);
        clientes.set(userId, cliente);
      }
      return cliente;
    },
    soltar,
    soltarExcepto(vigentes) {
      for (const userId of [...clientes.keys()]) {
        if (!vigentes.has(userId)) soltar(userId);
      }
    },
  };
}
