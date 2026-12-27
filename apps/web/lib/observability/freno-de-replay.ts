import { rutaSinReplay } from "./rutas-sin-replay";

/**
 * Detiene la grabacion de pantalla en cuanto EMPIEZA el paso a una ruta que no
 * se graba (Pago al recibir, B15). Si esperara a que esa pantalla se monte,
 * alcanzaria a copiarla.
 *
 * Corre en instrumentation-client.ts, que se carga en todas las paginas: aqui
 * nada puede lanzar.
 */
interface Grabacion {
  stop: () => Promise<void>;
}

let grabacion: Grabacion | undefined;
let vaSinReplay = false;

/** Se guarda aqui y no se pide con Sentry.getReplay(): ese import meteria Replay en el arranque de todas las paginas. */
export function recordarGrabacion(nueva: Grabacion): void {
  grabacion = nueva;
}

/** Ni en una ruta que no se graba, ni de camino a una. */
export function sePuedeGrabar(): boolean {
  return !vaSinReplay && !rutaSinReplay(window.location.pathname, window.location.search);
}

/** `direccion` llega como la da Next: relativa o completa, con parametros. */
export function frenarReplayHacia(direccion: string): void {
  try {
    const { pathname, search } = new URL(direccion, window.location.href);
    vaSinReplay = rutaSinReplay(pathname, search);
    if (vaSinReplay) void grabacion?.stop()?.catch(() => {});
  } catch {
    // Una direccion que no se entiende no es /pagar; y si la grabacion fallo al detenerse, /pagar lo intenta otra vez al montar.
  }
}
