/**
 * Con que cuenta dormida se abre /chat/<id> cuando la cuenta activa no
 * participa en el chat (D9, D10 y D12 de
 * openspec/changes/chat-multicuentas/design.md). Lo usa el cascaron
 * app/(marketplace)/chat/[id]/chat-de-otra-cuenta.tsx.
 *
 * El orden:
 *   1. La pista de la bandeja (pista-de-cuenta.ts), si esa cuenta sigue
 *      dormida: cargarChat con su cliente, sin sondear a nadie.
 *   2. Sin pista, o si con ella el chat no aparece o la cuenta ya no sirve,
 *      la pista se borra y se sondean las demas dormidas EN PARALELO. Si
 *      participan varias, gana la de `ultimoUso` mas reciente (D12). Si la
 *      elegida no abre, o una que fallo salio de la boveda, se vuelve a sondear
 *      solo a las que participaban o fallaron, nunca a la que dijo que no.
 *   3. Con la cuenta elegida: cargarChat y el paso de Realtime (R30).
 *
 * R30: el chat de otra cuenta nunca se une a Realtime como anonimo. Antes de
 * devolver "abierto" se corre `realtime.setAuth()` SIN argumento: asi Realtime
 * deja el token fijo que puso supabase-js al crear el cliente y vuelve a
 * pedirlo al llavero en cada latido. Solo se abre si despues queda un token en
 * `accessTokenValue`. setAuth() no lanza cuando el llavero falla (realtime-js
 * 2.99.3 se queda con el token que tenia), asi que el motivo se le pregunta
 * al llavero directamente.
 *
 * Por que falla una cuenta, segun el llavero (se le pregunta tanto si falla
 * la carga o Realtime como si falla la consulta del sondeo):
 *   - `vencida` o `fuera`: la cuenta ya no esta en este telefono y cae del
 *     sondeo (el llavero ya la saco de la boveda);
 *   - `activa`: la cuenta ya es la de la cookie (se cambio a ella en otra
 *     pestaña) y el llavero no renueva su token. Ningun «Reintentar» la
 *     abriria: se devuelve "activa" con esa cuenta, y el cascaron pregunta de
 *     quien es la sesion y recarga la pagina normal;
 *   - cualquier otra cosa (sin red, cambio en curso): "error", y el cascaron
 *     ofrece «Reintentar».
 *
 * Despues de cada espera se pregunta si el cascaron sigue esperando esta
 * vuelta (`vigente`): si se desmonto o cambiaron las dormidas, no se piden mas
 * clientes ni se toca Realtime. El cliente se vuelve a pedir despues de cada
 * espera: solo vale el que el registro tiene ahora.
 *
 * Sin React ni navegador, para probarlo con node:test.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { SesionDeCuentaNoDisponible } from "@/lib/cuentas/llavero";
import type { Database } from "@/types/database.types";
import type { DatosChat, ResultadoCargarChat } from "./cargar-chat";
import type { ContextoChat } from "./contexto";

export type Participacion = "participa" | "no" | "error";
export type ResultadoSondeo = { estado: "encontrada"; userId: string } | { estado: "nadie" } | { estado: "error" };

/** Una cuenta dormida que puede abrir el chat. */
export interface Candidata {
  userId: string;
  ultimoUso: number;
}

/** El llavero no renueva el token de esa cuenta porque ya es la de la sesion principal. */
export interface YaEsLaActiva {
  estado: "activa";
  userId: string;
}

export type ResultadoAbrir =
  | { estado: "abierto"; userId: string; supabase: SupabaseClient<Database>; datos: DatosChat }
  | { estado: "nadie" }
  | { estado: "error" }
  /**
   * La cuenta del chat ya es la de la cookie (se cambio a ella en otra
   * pestaña): «Reintentar» volveria a fallar. El cascaron pregunta de quien es
   * la sesion y, si es de esa cuenta, recarga la pagina normal.
   */
  | YaEsLaActiva
  /** El cascaron ya no esperaba esta vuelta: no se pinta nada. */
  | { estado: "cancelado" };

export interface DepsAbrir {
  chatId: string;
  /** Las dormidas de ahora, releidas de la boveda en cada llamada (cuentasDormidas). */
  dormidas(): readonly Candidata[];
  /** La cuenta de la pista de la bandeja, o null. */
  pista: string | null;
  borrarPista(): void;
  /** clienteDeCuenta: uno por cuenta. Lanza con el interruptor apagado. */
  cliente(userId: string): SupabaseClient<Database>;
  /** cargarChat con el cliente de esa cuenta, sin consultaProducto (R27). */
  cargar(ctx: ContextoChat): Promise<ResultadoCargarChat>;
  /** Llavero.token: solo para saber por que no se pudo abrir con una cuenta. */
  token(userId: string): Promise<string>;
  /** false si el cascaron se desmonto o cambiaron las dormidas. */
  vigente(): boolean;
}

/** Lo que deja intentar abrir con una cuenta, antes de decidir si se sigue con otra. */
type Intento = ResultadoAbrir | { estado: "fuera" } | { estado: "no_encontrado" };

type Realtime = { tipo: "listo"; supabase: SupabaseClient<Database> } | { tipo: "sin_token" } | { tipo: "cancelado" };

const CANCELADO = { estado: "cancelado" } as const;

/**
 * Que vuelta espera el cascaron. Sin el chat abierto, una ronda nueva con cada
 * «Reintentar» y con cada cambio en el conjunto de dormidas (no en su orden):
 * una cuenta que el llavero saca de la boveda cae del sondeo en vez de dejar el
 * chat en «Reintentar». Con el chat abierto, la ronda que lo abrio: que entre o
 * salga otra cuenta no lo vuelve a cargar.
 */
export function rondaDelCascaron(abiertaEn: string | null, intento: number, dormidas: readonly string[]): string {
  if (abiertaEn !== null) return abiertaEn;
  return `${intento}:${[...dormidas].sort().join(",")}`;
}

/** En paralelo; si participan varias, gana el ultimoUso mas reciente (D12). */
export async function sondearCuentaDelChat(
  candidatas: readonly Candidata[],
  participa: (userId: string) => Promise<Participacion>,
): Promise<ResultadoSondeo> {
  const respuestas = await Promise.all(
    candidatas.map(async (candidata): Promise<Participacion> => {
      try {
        return await participa(candidata.userId);
      } catch {
        // Un cliente que no se pudo crear cuenta como error, igual que la consulta.
        return "error";
      }
    }),
  );
  const ganadora = candidatas
    .filter((_, i) => respuestas[i] === "participa")
    .reduce<Candidata | null>((mejor, candidata) => (mejor && mejor.ultimoUso >= candidata.ultimoUso ? mejor : candidata), null);
  if (ganadora) return { estado: "encontrada", userId: ganadora.userId };
  return respuestas.includes("error") ? { estado: "error" } : { estado: "nadie" };
}

/** Si la cuenta de `supabase` participa en el chat. La RLS de chats solo deja ver los propios. */
export async function participaEnChat(supabase: SupabaseClient<Database>, chatId: string): Promise<Participacion> {
  const { data, error } = await supabase.from("chats").select("id").eq("id", chatId).maybeSingle();
  if (error) return "error";
  return data ? "participa" : "no";
}

export async function abrirChatDeOtraCuenta(deps: DepsAbrir): Promise<ResultadoAbrir> {
  const dormidas = deps.dormidas();
  const { pista } = deps;
  if (pista !== null && dormidas.some((cuenta) => cuenta.userId === pista)) {
    const intento = await abrirCon(pista, deps);
    // Un error se queda con su pista: «Reintentar» vuelve a probar esa cuenta.
    if (intento.estado !== "fuera" && intento.estado !== "no_encontrado") return intento;
  }
  if (pista !== null) deps.borrarPista();
  return sondearYAbrir(
    dormidas.filter((cuenta) => cuenta.userId !== pista),
    deps,
  );
}

async function sondearYAbrir(iniciales: readonly Candidata[], deps: DepsAbrir): Promise<ResultadoAbrir> {
  let candidatas = iniciales;
  // Cada vuelta saca al menos una candidata: termina. Una vuelta nueva solo
  // le pregunta a las que participaban o fallaron: la que dijo que no ya no
  // esta en el chat y no se le vuelve a preguntar.
  for (;;) {
    if (!deps.vigente()) return CANCELADO;
    const fallaron = new Set<string>();
    const participaron = new Set<string>();
    const participa = async (userId: string): Promise<Participacion> => {
      let respuesta: Participacion;
      try {
        respuesta = await participaEnChat(deps.cliente(userId), deps.chatId);
      } catch {
        respuesta = "error";
      }
      if (respuesta === "error") fallaron.add(userId);
      if (respuesta === "participa") participaron.add(userId);
      return respuesta;
    };
    const sondeo = await sondearCuentaDelChat(candidatas, participa);
    if (!deps.vigente()) return CANCELADO;
    if (sondeo.estado === "nadie") return sondeo;
    if (sondeo.estado === "error") {
      // Se le pregunta al llavero por que fallaron. Si una ya es la de la
      // cookie, ningun «Reintentar» la abriria: el cascaron decide.
      const motivos = await Promise.all([...fallaron].map((userId) => porQueFallo(userId, deps)));
      if (!deps.vigente() || motivos.some((motivo) => motivo.estado === "cancelado")) return CANCELADO;
      const activa = motivos.find((motivo): motivo is YaEsLaActiva => motivo.estado === "activa");
      if (activa) return activa;
      // El llavero saca de la boveda la cuenta que vencio: sin ella se vuelve a
      // sondear, en vez de quedarse en «Reintentar» por una cuenta que ya no esta.
      const fallidas = candidatas.filter((cuenta) => fallaron.has(cuenta.userId));
      const siguen = soloLasQueSiguen(fallidas, deps.dormidas());
      if (siguen.length === fallidas.length) return sondeo;
      candidatas = siguen;
      continue;
    }
    const intento = await abrirCon(sondeo.userId, deps);
    if (intento.estado !== "fuera" && intento.estado !== "no_encontrado") return intento;
    candidatas = candidatas.filter(
      (cuenta) => cuenta.userId !== sondeo.userId && (participaron.has(cuenta.userId) || fallaron.has(cuenta.userId)),
    );
  }
}

function soloLasQueSiguen(candidatas: readonly Candidata[], dormidas: readonly Candidata[]): Candidata[] {
  const ids = new Set(dormidas.map((cuenta) => cuenta.userId));
  return candidatas.filter((cuenta) => ids.has(cuenta.userId));
}

/** cargarChat con el cliente de la cuenta y, si abre, el paso de Realtime (R30). */
async function abrirCon(userId: string, deps: DepsAbrir): Promise<Intento> {
  let carga: ResultadoCargarChat;
  try {
    carga = await deps.cargar({ supabase: deps.cliente(userId), userId });
  } catch {
    carga = { estado: "error", motivo: "chat" };
  }
  if (!deps.vigente()) return CANCELADO;
  if (carga.estado === "no_encontrado") return { estado: "no_encontrado" };
  if (carga.estado === "error") return porQueFallo(userId, deps);

  const realtime = await realtimeConToken(userId, deps);
  if (realtime.tipo === "cancelado") return CANCELADO;
  if (realtime.tipo === "sin_token") return porQueFallo(userId, deps);
  return { estado: "abierto", userId, supabase: realtime.supabase, datos: carga.datos };
}

/**
 * R30. `setAuth()` sin argumento devuelve Realtime al callback `accessToken`
 * (el llavero), ahora y en cada latido. Sin token en `accessTokenValue`, el
 * mensaje de union de los canales del chat saldria sin access_token.
 */
async function realtimeConToken(userId: string, deps: DepsAbrir): Promise<Realtime> {
  try {
    const supabase = deps.cliente(userId);
    await supabase.realtime.setAuth();
    if (!deps.vigente()) return { tipo: "cancelado" };
    // Si el registro lo solto y creo otro mientras tanto, ese otro no paso por setAuth().
    if (deps.cliente(userId) !== supabase || !supabase.realtime.accessTokenValue) return { tipo: "sin_token" };
    return { tipo: "listo", supabase };
  } catch {
    return deps.vigente() ? { tipo: "sin_token" } : { tipo: "cancelado" };
  }
}

/**
 * El chat, su consulta o Realtime fallaron con esa cuenta: el llavero dice si
 * la cuenta ya no esta en el telefono (cae del sondeo), si ya es la de la
 * cookie («activa») o si es un fallo para «Reintentar».
 */
async function porQueFallo(userId: string, deps: DepsAbrir): Promise<Intento> {
  let motivo: Intento = { estado: "error" };
  try {
    await deps.token(userId);
  } catch (error) {
    if (error instanceof SesionDeCuentaNoDisponible) {
      if (error.estado === "vencida" || error.estado === "fuera") motivo = { estado: "fuera" };
      else if (error.estado === "activa") motivo = { estado: "activa", userId };
    }
  }
  if (!deps.vigente()) return CANCELADO;
  return motivo;
}
