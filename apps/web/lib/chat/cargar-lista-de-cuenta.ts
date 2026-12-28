/**
 * La lista de chats de una cuenta dormida para la bandeja de /chat, con el
 * cliente de Supabase de esa cuenta (clienteDeCuenta) y el llavero.
 *
 * Primero pide el token a mano, para saber con cual consulta. Si PostgREST lo
 * rechaza (PGRST301 o PGRST303), pide otro una sola vez, con ese como
 * `rechazado`, y reintenta una sola vez: el llavero solo refresca cuando el
 * rechazado es el vigente.
 *
 * Que devuelve (tabla de fallos de design.md):
 *   - El llavero dice `vencida`: "vencida". El aviso ya lo dio el llavero en su
 *     `renovar` (useVencidas lo escucha); el `alVencida` de la bandeja solo lo repite.
 *   - El llavero dice `fuera` o `activa`: "fuera". La bandeja la quita sin aviso.
 *   - Cualquier otro error: "reintentando", con la espera de
 *     RETRASOS_REINTENTO_MS que toca a `intento`. Eso cubre sin red, el llavero
 *     `sin_red` o `en_cambio`, 5xx, 429, el tope y un segundo rechazo.
 *
 * El llavero tambien lanza desde el callback `accessToken` del cliente, a
 * mitad de la consulta. Con throwOnError (lista-core.ts) ese error llega tal
 * cual, verificado en @supabase/postgrest-js 2.99.3, y se clasifica igual.
 *
 * A quien vende en alguno de sus chats se le piden tambien las etiquetas de sus
 * clientes, con el mismo cliente. Si no llegan, la lista sale sin ellas: el
 * error ya se reporto y no estorba a leer mensajes (igual que en
 * use-fichas-de-clientes.ts).
 *
 * Sin React ni navegador, para probarlo con node:test.
 */
import { PostgrestError, type SupabaseClient } from "@supabase/supabase-js";
import { RETRASOS_REINTENTO_MS, SesionDeCuentaNoDisponible } from "@/lib/cuentas/llavero";
import type { Database } from "@/types/database.types";
import { FICHAS_DE_CLIENTE_ACTIVAS } from "./bandera-fichas";
import { leerFichas } from "./ficha-de-cliente";
import { clienteDelChat, conSusEtiquetas } from "./fila-de-chat";
import { listaDeChats, type ChatDeLista, type CorteDeChats } from "./lista-core";

export type EstadoLista =
  | { estado: "ok"; chats: ChatDeLista[]; /** Null si es la lista entera. */ siguiente: CorteDeChats | null }
  | { estado: "vencida" }
  | { estado: "fuera" }
  | { estado: "reintentando"; dentroDeMs: number };

export interface DepsListaDeCuenta {
  supabase: SupabaseClient<Database>;
  /** El llavero: `rechazado` es el token que PostgREST acaba de rechazar. */
  token(userId: string, rechazado?: string): Promise<string>;
  /** Los fallos seguidos de esta cuenta: elige la espera del siguiente reintento. */
  intento: number;
  /** Hasta donde se ve su lista: ver listaDeChats. */
  leidos?: number;
  /**
   * Un error que contesto PostgREST con su codigo y que no se arreglo
   * renovando el token: Sentry `warning` (tabla de fallos de design.md). Lleva
   * el mensaje y el codigo de PostgREST, nunca un token.
   */
  reportar?(error: unknown): void;
}

/** Los codigos con que PostgREST rechaza un JWT que no vale. */
const RECHAZOS_DE_SESION: ReadonlySet<string> = new Set(["PGRST301", "PGRST303"]);

export async function cargarListaDeCuenta(userId: string, deps: DepsListaDeCuenta): Promise<EstadoLista> {
  let usado: string;
  try {
    usado = await deps.token(userId);
  } catch (error) {
    return clasificar(error, deps);
  }

  try {
    return await leer(userId, deps);
  } catch (error) {
    if (!esRechazoDeSesion(error)) return clasificar(error, deps);
  }

  try {
    await deps.token(userId, usado);
    return await leer(userId, deps);
  } catch (error) {
    return clasificar(error, deps);
  }
}

async function leer(userId: string, { supabase, leidos }: DepsListaDeCuenta): Promise<EstadoLista> {
  const { value } = await listaDeChats({ supabase, userId }, leidos);
  return { estado: "ok", chats: await conLasSuyas(value.visibleChats, userId, supabase), siguiente: value.siguiente };
}

async function conLasSuyas(chats: ChatDeLista[], userId: string, supabase: SupabaseClient<Database>): Promise<ChatDeLista[]> {
  if (!FICHAS_DE_CLIENTE_ACTIVAS || !chats.some((chat) => clienteDelChat(chat, userId) !== null)) return chats;
  const fichas = await leerFichas({ supabase, userId });
  return fichas.ok ? conSusEtiquetas(chats, userId, fichas.datos) : chats;
}

function esRechazoDeSesion(error: unknown): boolean {
  return error instanceof PostgrestError && RECHAZOS_DE_SESION.has(error.code);
}

function clasificar(error: unknown, { intento, reportar }: DepsListaDeCuenta): EstadoLista {
  if (error instanceof SesionDeCuentaNoDisponible) {
    if (error.estado === "vencida") return { estado: "vencida" };
    if (error.estado === "fuera" || error.estado === "activa") return { estado: "fuera" };
  } else if (error instanceof PostgrestError && error.code) {
    // Sin codigo no lo contesto PostgREST: es la pasarela (un 502 en HTML).
    reportar?.(error);
  }
  return { estado: "reintentando", dentroDeMs: esperaDe(intento) };
}

/** 30 s, 1, 2 y 5 min; desde ahi, 5 min cada vez. */
function esperaDe(intento: number): number {
  const ultimo = RETRASOS_REINTENTO_MS.length - 1;
  const paso = Number.isInteger(intento) && intento > 0 ? Math.min(intento, ultimo) : 0;
  return RETRASOS_REINTENTO_MS[paso]!;
}
