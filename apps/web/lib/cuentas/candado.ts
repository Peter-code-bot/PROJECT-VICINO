/**
 * Candado por cuenta: serializa todo lo que toca los tokens de una misma
 * cuenta (llavero, cambio de cuenta, Quitar, Salir de todas), entre pestañas.
 *
 * Sin referencias a globales del navegador: `locks()` se evalua en cada
 * llamada, asi que el modulo es seguro en SSR y se prueba en Node. Orden de
 * toma: primero el candado de cuenta y despues el de auth-js; nunca dos
 * candados de cuenta a la vez.
 */

export type Candado = <T>(userId: string, tarea: () => Promise<T>) => Promise<T>;

export interface GestorDeCandados {
  request<T>(nombre: string, opciones: { mode: "exclusive" }, tarea: () => Promise<T>): Promise<T>;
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

  function conMutex<T>(userId: string, tarea: () => Promise<T>): Promise<T> {
    if (!avisado) {
      avisado = true;
      opciones.avisarSinLocks();
    }
    const previa = colas.get(userId) ?? Promise.resolve();
    // Una tarea anterior que fallo no debe impedir la siguiente.
    const actual = previa.then(tarea, tarea);
    const cola = actual.then(
      () => undefined,
      () => undefined,
    );
    colas.set(userId, cola);
    void cola.then(() => {
      if (colas.get(userId) === cola) colas.delete(userId);
    });
    return actual;
  }

  return <T>(userId: string, tarea: () => Promise<T>): Promise<T> => {
    const gestor = opciones.locks();
    if (!gestor) return conMutex(userId, tarea);
    return gestor.request(nombreDeCandado(userId), { mode: "exclusive" }, tarea);
  };
}
