"use client";
import { destinoAutenticadoSeguro } from "./destino-seguro";

const CLAVE = "vicino:llegada-al-entrar";
const VIGENCIA_MS = 30 * 60_000;

/**
 * Detrás de la primera pantalla que se abre al entrar puede quedar el camino de entrar
 * (Google, crear la cuenta). Se anota cuál va a ser, para que su «Volver» no regrese ahí.
 */
export function anotarLlegada(destino: unknown): void {
  const ruta = destinoAutenticadoSeguro(destino).split(/[?#]/, 1)[0];
  try {
    if (ruta === "/") sessionStorage.removeItem(CLAVE);
    else sessionStorage.setItem(CLAVE, JSON.stringify({ ruta, vence: Date.now() + VIGENCIA_MS }));
  } catch { /* Sin almacenamiento, «Volver» usa el historial. */ }
}

/** true si esta pantalla es la primera que se abrió al entrar. Vale una vez. */
export function tomarLlegada(): boolean {
  try {
    const { ruta, vence } = JSON.parse(sessionStorage.getItem(CLAVE) ?? "{}") as { ruta?: string; vence?: number };
    if (ruta !== window.location.pathname) return false;
    sessionStorage.removeItem(CLAVE);
    return Number(vence) > Date.now();
  } catch { return false; }
}
