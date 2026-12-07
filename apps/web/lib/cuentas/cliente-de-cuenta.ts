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

/** Lo que el registro necesita de la boveda (boveda.ts); puertos.ts pone los cables. */
export interface BovedaDelRegistro {
  /** suscribirBoveda: cada escritura de esta pestaña y el evento `storage` de otra. Devuelve como dejar de oir. */
  suscribir(alCambiar: () => void): () => void;
  /** Las cuentas que hay AHORA en la boveda de verdad, nunca la instantanea del servidor. */
  cuentas(): ReadonlySet<string>;
}

/**
 * Un cliente por cuenta, que se suelta cuando su cuenta sale de la boveda:
 * Quitar, Salir de todas, el llavero con un refresh token muerto u otra
 * pestaña. Asi no queda vivo aunque nadie lo soltara a mano, por ejemplo si la
 * cuenta salio mientras use-no-leidos-cuentas estaba desmontado.
 *
 * - Mira la boveda de verdad, no lo que pinta React: en la pasada de
 *   hidratacion useCuentas da la instantanea del servidor, sin cuentas, y
 *   soltar con esa lista tiraba el cliente del chat recien abierto.
 * - Suelta en la tarea siguiente al aviso, nunca dentro: el chat de esa cuenta
 *   se desmonta en el render que dispara ese mismo aviso y quita ahi sus
 *   canales; su cliente se suelta despues (chat-de-otra-cuenta.tsx).
 * - Oye la boveda solo mientras tenga algun cliente; apagada la funcion, nunca.
 */
export function crearRegistroDeClientes(
  fabrica: (userId: string) => SupabaseClient<Database>,
  activo: () => boolean,
  boveda: BovedaDelRegistro,
): RegistroDeClientes {
  const clientes = new Map<string, SupabaseClient<Database>>();
  let dejarDeOir: (() => void) | null = null;

  /** Suelta los clientes cuya cuenta ya no esta en la boveda. */
  function barrer(): void {
    if (clientes.size === 0) return;
    const enLaBoveda = boveda.cuentas();
    for (const userId of [...clientes.keys()]) {
      if (!enLaBoveda.has(userId)) soltar(userId);
    }
  }

  function alCambiarLaBoveda(): void {
    setTimeout(barrer, 0);
  }

  function soltar(userId: string): void {
    const cliente = clientes.get(userId);
    if (!cliente) return;
    clientes.delete(userId);
    if (clientes.size === 0) {
      dejarDeOir?.();
      dejarDeOir = null;
    }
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
        dejarDeOir ??= boveda.suscribir(alCambiarLaBoveda);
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
