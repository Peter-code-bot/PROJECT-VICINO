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
 * topes de red). Con navigator.locks el tope va como la señal de `request`; en
 * el respaldo por pestaña, como un plazo sobre la cola.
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

export function nombreDeCandado(userId: string): string {
  return `vicino-cuenta:${userId}`;
}

export function crearCandado(opciones: {
  locks: () => GestorDeCandados | null;
  avisarSinLocks: () => void;
}): Candado {
  // Respaldo por pestaña (iOS < 15.4 no tiene navigator.locks): una cola
  // encadenada por cuenta. No protege entre pestañas; es lo mejor posible.
  const colas = new Map<string, Promise<unknown>>();
  let avisado = false;

  function conMutex<T>(userId: string, tarea: () => Promise<T>, esperaMaxMs: number | undefined): Promise<T> {
    if (!avisado) {
      avisado = true;
      opciones.avisarSinLocks();
    }
    let agotada = false;
    let reloj: ReturnType<typeof setTimeout> | undefined;
    const turno = (): Promise<T> => {
      clearTimeout(reloj);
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
      reloj = setTimeout(() => {
        agotada = true;
        rechazar(new EsperaDeCandadoAgotada());
      }, esperaMaxMs);
    });
    return Promise.race([actual, plazo]);
  }

  function conLocks<T>(gestor: GestorDeCandados, userId: string, tarea: () => Promise<T>, esperaMaxMs: number | undefined): Promise<T> {
    const nombre = nombreDeCandado(userId);
    if (esperaMaxMs === undefined) return gestor.request(nombre, { mode: "exclusive" }, tarea);
    const controlador = new AbortController();
    const reloj = setTimeout(() => controlador.abort(new EsperaDeCandadoAgotada()), esperaMaxMs);
    let concedido = false;
    return gestor
      .request(nombre, { mode: "exclusive", signal: controlador.signal }, () => {
        // Concedido: la señal ya no aborta nada (navigator.locks la ignora desde aqui).
        concedido = true;
        clearTimeout(reloj);
        return tarea();
      })
      .catch((error: unknown) => {
        clearTimeout(reloj);
        // Abortada antes de concederse: la espera se agoto y la tarea no corrio.
        if (!concedido && controlador.signal.aborted) throw new EsperaDeCandadoAgotada();
        throw error;
      });
  }

  return <T>(userId: string, tarea: () => Promise<T>, opcionesCandado?: OpcionesCandado): Promise<T> => {
    const esperaMaxMs = opcionesCandado?.esperaMaxMs;
    const gestor = opciones.locks();
    if (!gestor) return conMutex(userId, tarea, esperaMaxMs);
    return conLocks(gestor, userId, tarea, esperaMaxMs);
  };
}
