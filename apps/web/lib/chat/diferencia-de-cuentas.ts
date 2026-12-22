/**
 * Que vivos de no leidos abre y cuales cierra use-no-leidos-cuentas.ts cuando
 * cambia el conjunto de cuentas dormidas (D13 y D14 de
 * openspec/changes/chat-multicuentas/design.md).
 *
 * Solo las cuentas que cambian:
 *   - Una que sigue dormida no se cierra ni se reabre. En la app nativa
 *     reinstalar su pausa pausaria un momento todos los canales de su cliente,
 *     tambien los del chat abierto con esa cuenta.
 *   - Solo se suelta el cliente de una cuenta que SALE. En la pasada de
 *     hidratacion la boveda todavia se lee vacia (instantaneaBovedaServidor):
 *     no habia ninguna abierta, asi que no sale nadie y no se suelta el
 *     cliente que el chat de otra cuenta acaba de pedir.
 *
 * Pura, para probarla con node:test.
 */

export interface DiferenciaDeCuentas {
  /** No estaban y ahora si: se abre su vivo. En el orden de `ahora`. */
  entran: string[];
  /** Estaban y ya no: se cierra su vivo y se suelta su cliente. En el orden de `antes`. */
  salen: string[];
}

export function diferenciaDeCuentas(antes: Iterable<string>, ahora: Iterable<string>): DiferenciaDeCuentas {
  const previas = new Set(antes);
  const actuales = new Set(ahora);
  return {
    entran: [...actuales].filter((userId) => !previas.has(userId)),
    salen: [...previas].filter((userId) => !actuales.has(userId)),
  };
}
