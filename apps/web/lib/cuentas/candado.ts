/**
 * Candado por cuenta: serializa todo lo que toca los tokens de una misma
 * cuenta (llavero, cambio de cuenta, Quitar, Salir de todas), entre pestañas.
 *
 * Sin referencias a globales del navegador: `locks()` se evalua en cada
 * llamada, asi que el modulo es seguro en SSR y se prueba en Node. Orden de
 * toma: primero el candado de cuenta y despues el de auth-js; nunca dos
 * candados de cuenta a la vez.
 *
 * Con `esperaMaxMs`, la espera para CONSEGUIRLO tiene tope: pasado el plazo
 * rechaza con EsperaDeCandadoAgotada y la tarea ya no corre nunca. Una vez
 * concedido, la tarea corre entera: el tope no la corta (la acotan sus propios
 * topes de red). Con navigator.locks el tope va como la señal de `request` y
 * vence aunque navigator.locks no conteste ni a la señal; en el respaldo por
 * pestaña, como un plazo sobre la cola.
 *
 * Si navigator.locks rechaza ANTES de correr la tarea (documento inactivo,
 * origen opaco), la tarea corre una sola vez en el respaldo por pestaña, con el
 * mismo tope (el que quede): cambiar, Quitar y Salir de todas no se quedan cargando. Si ya
 * habia empezado, no se vuelve a correr y su error llega a quien llama. El
 * respaldo recibe lo que queda del tope, no el tope entero. Agotar
 * el tope no es un rechazo de esos: rechaza con EsperaDeCandadoAgotada.
 */

export interface OpcionesCandado {
  /** Lo mas que se espera para CONSEGUIR el candado. Sin esto, se espera lo que haga falta. */
  esperaMaxMs?: number;
}

export type Candado = <T>(userId: string, tarea: () => Promise<T>, opciones?: OpcionesCandado) => Promise<T>;

/** El candado no se consiguio dentro de `esperaMaxMs`: la tarea no corrio ni va a correr. Mensaje fijo: puede acabar en Sentry. */
export class EsperaDeCandadoAgotada extends Error {
  constructor() {
    super("Espera del candado de cuenta agotada");
    this.name = "EsperaDeCandadoAgotada";
  }
}

export interface GestorDeCandados {
  request<T>(nombre: string, opciones: { mode: "exclusive"; signal?: AbortSignal }, tarea: () => Promise<T>): Promise<T>;
}

/** Lo que se usa de navigator.locks (LockManager). Como alli, el callback recibe el lock concedido. */
export interface LocksDelNavegador {
  request<T>(nombre: string, opciones: { mode: "exclusive"; signal?: AbortSignal }, alConceder: (lock: unknown) => T): Promise<T>;
}

/**
 * GestorDeCandados sobre navigator.locks, que llega como argumento: aqui no se
 * toca ningun global. La señal, si la hay, es el tope de espera: abortada antes
 * de concederse, saca la peticion de la cola y la tarea ya no corre. Sin ella
 * no se manda ni la clave. La tarea corre sin el lock, que no se usa.
 */
export function gestorDeLocks(locks: LocksDelNavegador): GestorDeCandados {
  return {
    request: async <T>(nombre: string, opciones: { mode: "exclusive"; signal?: AbortSignal }, tarea: () => Promise<T>): Promise<T> =>
      await locks.request(nombre, opciones.signal ? { mode: opciones.mode, signal: opciones.signal } : { mode: opciones.mode }, () => tarea()),
  };
}

export function nombreDeCandado(userId: string): string {
  return `vicino-cuenta:${userId}`;
}

/**
 * Por que se usa el respaldo por pestaña: no hay navigator.locks (iOS 15.0 a
 * 15.3), o hay y rechazo antes de correr la tarea (documento inactivo, origen
 * opaco). Cada causa se avisa una sola vez por pestaña.
 */
export type CausaDelRespaldo = "sin_locks" | "rechazo";

/** Los temporizadores del candado; en produccion, los globales. */
export interface TemporizadoresDelCandado {
  setTimeout: (accion: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeout: (id: ReturnType<typeof setTimeout> | undefined) => void;
}

export function crearCandado(opciones: {
  locks: () => GestorDeCandados | null;
  avisarSinLocks: (causa: CausaDelRespaldo) => void;
  /** Reloj monotonico en ms para medir lo que queda del tope (por defecto, performance.now()). Los tests lo manejan a mano. */
  ahora?: () => number;
  /** Por defecto, los globales, leidos en cada uso para que un reloj falso los alcance. */
  temporizadores?: TemporizadoresDelCandado;
}): Candado {
  const ahora = opciones.ahora ?? ((): number => performance.now());
  const temporizadores: TemporizadoresDelCandado = opciones.temporizadores ?? {
    setTimeout: (accion, ms) => setTimeout(accion, ms),
    clearTimeout: (id) => clearTimeout(id),
  };
  // Respaldo por pestaña (iOS < 15.4 no tiene navigator.locks, o rechaza): una
  // cola encadenada por cuenta. No protege entre pestañas; es lo mejor posible.
  const colas = new Map<string, Promise<unknown>>();
  const avisadas = new Set<CausaDelRespaldo>();

  function conMutex<T>(
    userId: string,
    tarea: () => Promise<T>,
    esperaMaxMs: number | undefined,
    causa: CausaDelRespaldo,
  ): Promise<T> {
    if (!avisadas.has(causa)) {
      avisadas.add(causa);
      opciones.avisarSinLocks(causa);
    }
    let agotada = false;
    let reloj: ReturnType<typeof setTimeout> | undefined;
    const turno = (): Promise<T> => {
      temporizadores.clearTimeout(reloj);
      // Quien ya se rindio no corre: su turno pasa en el acto al siguiente.
      return agotada ? Promise.reject(new EsperaDeCandadoAgotada()) : tarea();
    };
    const previa = colas.get(userId) ?? Promise.resolve();
    // Una tarea anterior que fallo no debe impedir la siguiente.
    const actual = previa.then(turno, turno);
    const cola = actual.then(
      () => undefined,
      () => undefined,
    );
    colas.set(userId, cola);
    void cola.then(() => {
      if (colas.get(userId) === cola) colas.delete(userId);
    });
    if (esperaMaxMs === undefined) return actual;
    // El turno llega siempre en otra vuelta (then), asi que `reloj` ya existe cuando lo limpia.
    const plazo = new Promise<never>((_, rechazar) => {
      reloj = temporizadores.setTimeout(() => {
        agotada = true;
        rechazar(new EsperaDeCandadoAgotada());
      }, esperaMaxMs);
    });
    return Promise.race([actual, plazo]);
  }

  function conLocks<T>(gestor: GestorDeCandados, userId: string, tarea: () => Promise<T>, esperaMaxMs: number | undefined): Promise<T> {
    const nombre = nombreDeCandado(userId);
    let empezo = false;
    const correr = (): Promise<T> => {
      empezo = true;
      return tarea();
    };
    if (esperaMaxMs === undefined) {
      return gestor.request(nombre, { mode: "exclusive" }, correr).catch((error: unknown) => {
        // Rechazo antes de correr: una sola vez, en la cola de la pestaña.
        if (empezo) throw error;
        return conMutex(userId, tarea, undefined, "rechazo");
      });
    }
    const controlador = new AbortController();
    // Cuando empieza la espera: el respaldo recibe lo que queda del tope, no el tope entero otra vez.
    const inicio = ahora();
    let reloj: ReturnType<typeof setTimeout> | undefined;
    // El tope vence aunque navigator.locks no conteste ni a la señal: quien espera no se cuelga.
    const plazo = new Promise<never>((_, rechazar) => {
      reloj = temporizadores.setTimeout(() => {
        const agotada = new EsperaDeCandadoAgotada();
        controlador.abort(agotada);
        rechazar(agotada);
      }, esperaMaxMs);
    });
    const pedido = gestor
      .request(nombre, { mode: "exclusive", signal: controlador.signal }, () => {
        // Concedido tarde, con la espera ya agotada: quien llamo se rindio y la tarea no corre.
        if (controlador.signal.aborted) return Promise.reject(new EsperaDeCandadoAgotada());
        // Concedido a tiempo: la señal ya no aborta nada (navigator.locks la ignora desde aqui).
        temporizadores.clearTimeout(reloj);
        return correr();
      })
      .catch((error: unknown) => {
        temporizadores.clearTimeout(reloj);
        if (empezo) throw error;
        // Abortada antes de concederse: la espera se agoto y la tarea no corrio. No es un rechazo de navigator.locks.
        if (controlador.signal.aborted) throw new EsperaDeCandadoAgotada();
        // navigator.locks rechazo sin correrla: una sola vez, en la cola de la pestaña y con lo que queda del tope.
        return conMutex(userId, tarea, Math.max(0, esperaMaxMs - (ahora() - inicio)), "rechazo");
      });
    return Promise.race([pedido, plazo]);
  }

  return <T>(userId: string, tarea: () => Promise<T>, opcionesCandado?: OpcionesCandado): Promise<T> => {
    const esperaMaxMs = opcionesCandado?.esperaMaxMs;
    const gestor = opciones.locks();
    if (!gestor) return conMutex(userId, tarea, esperaMaxMs, "sin_locks");
    return conLocks(gestor, userId, tarea, esperaMaxMs);
  };
}
