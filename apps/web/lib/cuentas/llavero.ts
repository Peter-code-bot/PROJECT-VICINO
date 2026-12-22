/**
 * El llavero: el UNICO que renueva los tokens de las cuentas dormidas del
 * telefono (D3 de openspec/changes/chat-multicuentas/design.md).
 *
 * Cada cliente de Supabase por cuenta pide su token con la opcion
 * `accessToken` de supabase-js, en cada peticion y en cada latido de
 * Realtime (25 s). Por eso renueva por demanda, sin temporizador propio:
 *
 *   1. Con mas de 5 min de vida (UMBRAL_REFRESCO_MS) devuelve el token de la
 *      boveda sin red ni candado.
 *   2. Si no, un solo vuelo por pestaña y por cuenta, dentro del candado de
 *      la cuenta (candado.ts), el mismo que toman el cambio, Quitar y Salir de
 *      todas. Con mas de 10 s de vida (MARGEN_VIDA_MS) el token de la boveda
 *      se devuelve en el acto y el vuelo renueva por detras; solo con 10 s o
 *      menos se espera al vuelo. Dentro del candado, en este orden:
 *        a. con un cambio de cuenta en curso en cualquier pestaña no refresca
 *           (en_cambio), y la llamada siguiente vuelve a intentar;
 *        b. la cuenta de la cookie es del cliente principal y aqui nunca se
 *           refresca (activa);
 *        c. relee la entrada: si otra pestaña ya la renovo, usa esa;
 *        d. refresca en el cliente aislado y guarda antes de soltar el
 *           candado. Un 4xx de /token quita la cuenta (vencida); red, 5xx,
 *           429 o tope la conservan y esperan 30 s, 1, 2 y 5 min (sin_red).
 *      La espera para conseguir el candado tiene tope
 *      (TOPE_ESPERA_CANDADO_MS): agotada, cuenta como sin_red, con su espera.
 *   3. Sin poder renovar (en_cambio, sin_red), el token de la boveda sirve
 *      mientras le queden mas de 10 s (MARGEN_VIDA_MS).
 *
 * Nunca devuelve null ni una cadena vacia: supabase-js mandaria la peticion
 * solo con la anon key. Sin token util lanza SesionDeCuentaNoDisponible.
 *
 * Vuelos y esperas viven en memoria: el esquema de la boveda no cambia (su
 * Zod descarta los campos que no conoce).
 */
import type { Cuenta } from "./boveda";
import { EsperaDeCandadoAgotada, type Candado } from "./candado";
import { UMBRAL_REFRESCO_MS, nombreVisible } from "./cambio";
import { expDeJwt } from "./jwt";
import { TOPE_ESPERA_CANDADO_MS, type ResultadoProbar, type Tokens } from "./sesion-aislada";

export type EstadoNoDisponible = "vencida" | "sin_red" | "activa" | "fuera" | "en_cambio";

/** Lo que lanza el llavero sin un token util. El mensaje nunca lleva userId ni tokens: puede acabar en Sentry. */
export class SesionDeCuentaNoDisponible extends Error {
  readonly estado: EstadoNoDisponible;

  constructor(estado: EstadoNoDisponible) {
    super(`Sesion de cuenta no disponible (${estado})`);
    this.name = "SesionDeCuentaNoDisponible";
    this.estado = estado;
  }
}

/** Espera tras cada fallo sin veredicto seguido: 30 s, 1, 2 y 5 min; despues, 5 min cada vez. */
export const RETRASOS_REINTENTO_MS: readonly number[] = Object.freeze([30_000, 60_000, 120_000, 300_000]);

/** Un access token con menos vida que esto ya cuenta como vencido. */
export const MARGEN_VIDA_MS = 10_000;

export interface PuertoLlavero {
  ahora(): number;
  leer(userId: string): Cuenta | null;
  /** false si la entrada ya no esta, la escritura falla o es de otra sesion de GoTrue. */
  guardarTokens(userId: string, tokens: Tokens): boolean;
  quitar(userId: string): void;
  /** El userId de la cookie (getSession del cliente principal, con tope). Lanza si no se pudo saber. */
  cuentaActiva(): Promise<string | null>;
  /** Si hay un cambio de cuenta en curso en cualquier pestaña. */
  cambioEnCurso(): boolean;
  refrescar(tokens: Tokens): Promise<ResultadoProbar>;
  candado: Candado;
  /** Para Sentry. Nunca recibe tokens. */
  reportar(paso: string, error: unknown, nivel?: "warning" | "error"): void;
}

export interface Llavero {
  /** El access token vigente. `rechazado`: el que el servidor acaba de rechazar con un 401. */
  token(userId: string, rechazado?: string): Promise<string>;
  suscribirVencidas(oyente: (cuenta: { userId: string; nombre: string }) => void): () => void;
}

type OyenteVencidas = (cuenta: { userId: string; nombre: string }) => void;

/** Lo que deja un vuelo, antes de decidir que recibe cada quien lo espero. */
type Renovacion =
  | { ok: true; token: string }
  | { ok: false; estado: "vencida"; nombre: string }
  | { ok: false; estado: Exclude<EstadoNoDisponible, "vencida"> };

export function crearLlavero(puerto: PuertoLlavero): Llavero {
  const vuelos = new Map<string, Promise<Renovacion>>();
  /** Solo mientras dura una racha de fallos. `avisados`: de que ya se aviso en ella. */
  const esperas = new Map<string, { hasta: number; paso: number; avisados: readonly string[] }>();
  const oyentes = new Set<OyenteVencidas>();

  function vidaMs(cuenta: Cuenta): number {
    const exp = expDeJwt(cuenta.accessToken);
    // Sin un `exp` legible no se sabe cuanto le queda: cuenta como vencido.
    return exp === null ? Number.NEGATIVE_INFINITY : exp * 1000 - puerto.ahora();
  }

  /** Por vencer (5 min o menos), o el mismo token que el servidor acaba de rechazar. */
  function pideRenovar(cuenta: Cuenta, rechazado: string | undefined): boolean {
    return cuenta.accessToken === rechazado || vidaMs(cuenta) <= UMBRAL_REFRESCO_MS;
  }

  /** Aun util: mas de 10 s de vida (MARGEN_VIDA_MS) y no es el que el servidor ya rechazo. */
  function sirve(cuenta: Cuenta, rechazado: string | undefined): boolean {
    return cuenta.accessToken !== rechazado && vidaMs(cuenta) > MARGEN_VIDA_MS;
  }

  function enEspera(userId: string): boolean {
    const espera = esperas.get(userId);
    if (!espera) return false;
    const restante = espera.hasta - puerto.ahora();
    // Un reloj que salta hacia atras no alarga la espera mas alla de su propio retraso.
    return restante > 0 && restante <= RETRASOS_REINTENTO_MS[espera.paso]!;
  }

  /**
   * Un fallo que no dice nada de la cuenta: se queda y se reintenta con la
   * espera. Cada motivo se avisa una vez por racha: un telefono sin red
   * reintenta cada 5 min, y serian 14 avisos por hora de lo mismo.
   */
  function esperar(userId: string, motivo: string, error: unknown): { ok: false; estado: "sin_red" } {
    const previa = esperas.get(userId);
    const avisados = previa?.avisados ?? [];
    if (!avisados.includes(motivo)) puerto.reportar(motivo, error, "warning");
    const paso = Math.min((previa?.paso ?? -1) + 1, RETRASOS_REINTENTO_MS.length - 1);
    // `paso` queda acotado al ultimo retraso, que se repite desde ahi.
    esperas.set(userId, { hasta: puerto.ahora() + RETRASOS_REINTENTO_MS[paso]!, paso, avisados: [...new Set([...avisados, motivo])] });
    return { ok: false, estado: "sin_red" };
  }

  function avisarVencida(cuenta: { userId: string; nombre: string }): void {
    for (const oyente of [...oyentes]) {
      try {
        oyente(cuenta);
      } catch (error) {
        // Un oyente roto no convierte el "vencida" de quien pidio el token en otra cosa.
        puerto.reportar("llavero_oyente_vencida", error, "warning");
      }
    }
  }

  /** D3, paso 2, ya con el candado de la cuenta tomado. */
  async function renovarConCandado(userId: string, rechazado: string | undefined): Promise<Renovacion> {
    if (puerto.cambioEnCurso()) return { ok: false, estado: "en_cambio" };
    let activa: string | null;
    try {
      activa = await puerto.cuentaActiva();
    } catch (error) {
      // Sin saber de quien es la cookie no se refresca nada: podria ser esta.
      return esperar(userId, "llavero_cuenta_activa", error);
    }
    if (activa === userId) return { ok: false, estado: "activa" };
    const cuenta = puerto.leer(userId);
    if (!cuenta) return { ok: false, estado: "fuera" };
    if (!pideRenovar(cuenta, rechazado)) return { ok: true, token: cuenta.accessToken };

    const resultado = await puerto.refrescar({ accessToken: cuenta.accessToken, refreshToken: cuenta.refreshToken });
    if (!resultado.ok) {
      if (resultado.clase === "credencial") {
        puerto.quitar(userId);
        return { ok: false, estado: "vencida", nombre: nombreVisible(cuenta) };
      }
      return esperar(userId, "llavero_refrescar", resultado.error);
    }
    const tokens: Tokens = { accessToken: resultado.sesion.access_token, refreshToken: resultado.sesion.refresh_token };
    if (!tokens.accessToken || !tokens.refreshToken) {
      // Anomalia, no veredicto: la cuenta no se quita por esto (mismo criterio que refrescarSesion).
      return esperar(userId, "llavero_refrescar", new Error("refreshSession sin tokens"));
    }
    if (!puerto.guardarTokens(userId, tokens)) {
      // Tokens que no quedaron en la boveda no se usan: la boveda es lo unico
      // que ven las otras pestañas, el cambio y Quitar.
      puerto.reportar("llavero_guardar_tokens", new Error("La boveda no acepto los tokens renovados"), "warning");
      return { ok: false, estado: "fuera" };
    }
    return { ok: true, token: tokens.accessToken };
  }

  /** Nunca rechaza: todo fallo acaba en una Renovacion. Por eso un vuelo puede correr por detras sin que nadie lo espere. */
  async function renovar(userId: string, rechazado: string | undefined): Promise<Renovacion> {
    let renovacion: Renovacion;
    try {
      renovacion = await puerto.candado(userId, () => renovarConCandado(userId, rechazado), { esperaMaxMs: TOPE_ESPERA_CANDADO_MS });
    } catch (error) {
      // Ni el candado retenido mas alla del tope (otra pestaña, quiza congelada
      // en segundo plano) ni lo inesperado (navigator.locks que rechaza, un
      // puerto que lanza) son un veredicto sobre la cuenta: se queda y se
      // reintenta con la espera.
      return esperar(userId, error instanceof EsperaDeCandadoAgotada ? "llavero_espera_candado" : "llavero_inesperado", error);
    }
    if (renovacion.ok || renovacion.estado === "vencida") esperas.delete(userId);
    // Ya fuera del candado: un oyente nunca corre con el candado de una cuenta tomado.
    if (!renovacion.ok && renovacion.estado === "vencida") avisarVencida({ userId, nombre: renovacion.nombre });
    return renovacion;
  }

  function vuelo(userId: string, rechazado: string | undefined): Promise<Renovacion> {
    const enCurso = vuelos.get(userId);
    if (enCurso) return enCurso;
    const nuevo = renovar(userId, rechazado).finally(() => {
      if (vuelos.get(userId) === nuevo) vuelos.delete(userId);
    });
    vuelos.set(userId, nuevo);
    return nuevo;
  }

  /** D3, paso 3: el token de la boveda mientras viva. El que el servidor ya rechazo no cuenta como vivo. */
  function vigenteOLanza(userId: string, estado: "en_cambio" | "sin_red", rechazado: string | undefined): string {
    const cuenta = puerto.leer(userId);
    if (cuenta && sirve(cuenta, rechazado)) return cuenta.accessToken;
    throw new SesionDeCuentaNoDisponible(estado);
  }

  async function token(userId: string, rechazado?: string): Promise<string> {
    const cuenta = puerto.leer(userId);
    if (!cuenta) throw new SesionDeCuentaNoDisponible("fuera");
    if (!pideRenovar(cuenta, rechazado)) return cuenta.accessToken;
    // Mientras corre la espera de un reintento no se vuelve a la red.
    if (enEspera(userId)) return vigenteOLanza(userId, "sin_red", rechazado);
    const renovacion = vuelo(userId, rechazado);
    // Aun util: se devuelve ya y el vuelo renueva por detras. Una peticion con
    // un token valido no espera ni el candado ni la red.
    if (sirve(cuenta, rechazado)) return cuenta.accessToken;
    return resolver(userId, await renovacion, rechazado);
  }

  /** Lo que recibe quien espero el vuelo (10 s de vida o menos, o un token rechazado). */
  function resolver(userId: string, renovacion: Renovacion, rechazado: string | undefined): string {
    if (renovacion.ok) return renovacion.token;
    if (renovacion.estado === "en_cambio" || renovacion.estado === "sin_red") {
      return vigenteOLanza(userId, renovacion.estado, rechazado);
    }
    throw new SesionDeCuentaNoDisponible(renovacion.estado);
  }

  return {
    token,
    suscribirVencidas(oyente: OyenteVencidas): () => void {
      oyentes.add(oyente);
      return () => {
        oyentes.delete(oyente);
      };
    },
  };
}
