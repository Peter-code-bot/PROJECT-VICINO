"use client";

import { useSyncExternalStore } from "react";

const sinSuscripcion = () => () => {};

/**
 * false en el servidor y hasta que React arranca en el navegador. Antes de eso
 * un campo controlado enseña lo que la persona escribe, pero su estado sigue
 * vacío: mientras tanto se desactiva, para no perderlo sin decirlo.
 */
export function usePaginaArrancada(): boolean {
  return useSyncExternalStore(sinSuscripcion, () => true, () => false);
}
