import { filaDeChat, type FilaDeChat } from "./fila-de-chat";
import { CANALES_EXTERNOS, type CanalExterno, type FilaExterna } from "./fila-externa";
import type { ChatDeLista, CorteDeChats } from "./lista-core";
import { yaToca } from "./mezclar-whatsapp";

export type { FilaDeChat } from "./fila-de-chat";

/** Una cuenta guardada en el telefono, tal como la muestra la bandeja. */
export interface CuentaDeBandeja {
  userId: string;
  nombre: string;
  foto: string | null;
  /** Marca de tiempo (ms) del ultimo uso de la cuenta; desempata D12. */
  ultimoUso: number;
}

/** Una fila de la bandeja: la fila del chat mas la cuenta con la que se ve. */
export interface FilaDeBandeja {
  /**
   * `<userId de la cuenta>:<chatId>`: unica en toda la bandeja. Las de otra
   * red la llevan en medio (`<userId>:wa:<id>`), para no chocar con un chat.
   */
  llave: string;
  cuenta: CuentaDeBandeja;
  esActiva: boolean;
  /** Decide a que hilo abre la fila y si tiene menu (chat-item-card.tsx). */
  origen: "vicino" | CanalExterno;
  fila: FilaDeChat & Partial<Pick<FilaExterna, "vistaPrevia">>;
}

export interface Bandeja {
  filas: FilaDeBandeja[];
  /** No leidos de las filas que quedan, por cuenta. Solo trae las cuentas con lista. */
  noLeidos: ReadonlyMap<string, number>;
  total: number;
}

/** "todas" o el userId de una cuenta. */
export type FiltroBandeja = "todas" | string;

/** El instante de un updated_at; sin fecha o ilegible, -Infinity (va al final). */
function instante(valor: string | null): number {
  if (valor === null) return Number.NEGATIVE_INFINITY;
  const ms = Date.parse(valor);
  return Number.isNaN(ms) ? Number.NEGATIVE_INFINITY : ms;
}

/** D12: la activa si participa; si no, la de ultimoUso mas reciente (y, a igualdad, el userId menor). */
function pesaMas(a: CuentaDeBandeja, b: CuentaDeBandeja, activa: string): boolean {
  if (a.userId === activa) return true;
  if (b.userId === activa) return false;
  if (a.ultimoUso !== b.ultimoUso) return a.ultimoUso > b.ultimoUso;
  return a.userId < b.userId;
}

/**
 * Une las listas de chats de las cuentas del telefono en una sola bandeja
 * (D11): ordenada por updated_at de mas nuevo a mas viejo (sin fecha al
 * final), con un chat compartido entre dos cuentas del telefono contado una
 * vez (D12) y los no leidos sumados por cuenta. Pura: no toca la red ni muta
 * lo que recibe.
 *
 * Una cuenta sin lista (cargando o con error) simplemente no aporta filas, y
 * una lista de una cuenta que ya no esta en `cuentas` se ignora.
 *
 * `externasDeActiva` son las conversaciones de WhatsApp, Instagram y Messenger
 * que la activa tiene conectados: filas suyas, intercaladas por fecha y sumadas a sus no leidos, igual que en
 * la lista de una cuenta. Las de una dormida no salen: su hilo se abre y se
 * contesta con la sesion de la cookie.
 */
export function unirBandeja(
  listas: ReadonlyMap<string, readonly ChatDeLista[]>,
  activa: string,
  cuentas: readonly CuentaDeBandeja[],
  externasDeActiva: readonly FilaExterna[] = [],
): Bandeja {
  const porId = new Map(cuentas.map((cuenta) => [cuenta.userId, cuenta] as const));

  // Un ganador por chat: la cuenta que se queda con el.
  const ganadoras = new Map<string, { cuenta: CuentaDeBandeja; chat: ChatDeLista }>();
  for (const [userId, chats] of listas) {
    const cuenta = porId.get(userId);
    if (!cuenta) continue;
    for (const chat of chats) {
      const actual = ganadoras.get(chat.id);
      if (!actual || pesaMas(cuenta, actual.cuenta, activa)) ganadoras.set(chat.id, { cuenta, chat });
    }
  }

  const deVicino = [...ganadoras.values()].map(({ cuenta, chat }): FilaDeBandeja => ({
    llave: `${cuenta.userId}:${chat.id}`,
    cuenta,
    esActiva: cuenta.userId === activa,
    origen: "vicino",
    fila: filaDeChat(chat, cuenta.userId),
  }));
  const cuentaActiva = porId.get(activa);
  const deOtrasRedes = cuentaActiva
    ? externasDeActiva.map((fila): FilaDeBandeja => ({
        llave: `${activa}:${CANALES_EXTERNOS[fila.origen].llave}:${fila.id}`,
        cuenta: cuentaActiva,
        esActiva: true,
        origen: fila.origen,
        fila,
      }))
    : [];
  const filas = [...deVicino, ...deOtrasRedes].sort((a, b) => {
    const diferencia = instante(b.fila.updated_at) - instante(a.fila.updated_at);
    if (diferencia !== 0 && !Number.isNaN(diferencia)) return diferencia;
    return a.llave < b.llave ? -1 : a.llave > b.llave ? 1 : 0;
  });

  const noLeidos = new Map<string, number>();
  for (const userId of listas.keys()) {
    if (porId.has(userId)) noLeidos.set(userId, 0);
  }
  let total = 0;
  for (const { cuenta, fila } of filas) {
    noLeidos.set(cuenta.userId, (noLeidos.get(cuenta.userId) ?? 0) + fila.unread);
    total += fila.unread;
  }

  return { filas, noLeidos, total };
}

/** La lista de una cuenta a la que le faltan chats por traer. */
export interface ListaAMedias {
  cuenta: string;
  /** Desde donde sigue. */
  siguiente: CorteDeChats;
  cargando: boolean;
  /** Por que no llego lo que sigue. */
  error: string | null;
  verMas(): void;
}

/**
 * Las filas que se ven con un filtro: todas, o solo las de una cuenta. Mientras a
 * alguna de `aMedias` le falten chats, lo leido mas viejo que el ultimo que trajo
 * espera (yaToca). La que no pudo traer mas no detiene a las otras.
 */
export function filasDe(bandeja: Bandeja, filtro: FiltroBandeja, aMedias: readonly ListaAMedias[] = []): FilaDeBandeja[] {
  const cortes = aMedias.flatMap(({ siguiente, error }) => (error === null ? [siguiente.fecha] : []));
  return bandeja.filas.filter(({ cuenta, fila }) => (filtro === "todas" || cuenta.userId === filtro) && yaToca(fila, cortes));
}

/** «Ver más» de la bandeja: lo que sigue de cada lista, a la vez. Si alguna fallo, reintenta solo esa. */
export function porTraerDe(aMedias: readonly ListaAMedias[]): Pick<ListaAMedias, "cargando" | "error" | "verMas"> | null {
  if (aMedias.length === 0) return null;
  const caidas = aMedias.filter(({ error }) => error !== null);
  return {
    cargando: aMedias.some(({ cargando }) => cargando),
    error: caidas[0]?.error ?? null,
    verMas: () => (caidas.length > 0 ? caidas : aMedias).forEach((lista) => lista.verMas()),
  };
}

/** El filtro que de verdad se muestra: si su cuenta ya no esta, vuelve a «Todas». */
export function filtroVigente(filtro: FiltroBandeja, userIds: readonly string[]): FiltroBandeja {
  return userIds.includes(filtro) ? filtro : "todas";
}

/**
 * Si el filtro mostrado (`elegido`, ya con el regreso a «Todas») espera una
 * primera respuesta. `sinResponder` son las dormidas que aun no contestan.
 *   - «Todas»: espera mientras alguna dormida no conteste;
 *   - una dormida: espera mientras esa no conteste;
 *   - la activa: nunca, sus filas ya estan.
 */
export function pendienteDelFiltro(elegido: FiltroBandeja, sinResponder: readonly string[]): boolean {
  if (elegido === "todas") return sinResponder.length > 0;
  return sinResponder.includes(elegido);
}

/** Lo que se pinta bajo los filtros de la bandeja. */
export type ContenidoDeBandeja = "filas" | "esqueleto" | "vacio";

/**
 * Bajo los filtros van las filas si hay alguna, aunque falte la lista de una
 * dormida. Sin filas, el esqueleto de la lista mientras alguna dormida no ha
 * contestado por primera vez (`pendiente`), en vez de un hueco; y el vacio de
 * hoy cuando ya contestaron todas.
 */
export function contenidoDeBandeja(filas: number, pendiente: boolean): ContenidoDeBandeja {
  if (filas > 0) return "filas";
  return pendiente ? "esqueleto" : "vacio";
}
