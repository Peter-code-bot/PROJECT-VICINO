import { rutaSinReplay } from "./rutas-sin-replay";

/**
 * Detiene la grabacion de pantalla en cuanto EMPIEZA el paso a una ruta que no
 * se graba (Pago al recibir, B15). Si esperara a que esa pantalla se monte,
 * alcanzaria a copiarla. Y tambien en cuanto CAMBIA la direccion a una de esas:
 * si el servidor contesta con una redireccion, Next no avisa a donde va.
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
  vigilarLaDireccion();
}

function detener(): void {
  void grabacion?.stop()?.catch(() => {});
}

/**
 * Next escribe la direccion nueva (pushState o replaceState) en el mismo paso en que
 * pone la pantalla, y lo que cambio en ella se le cuenta a la grabacion despues: al
 * detenerla aqui no alcanza a copiar nada. Va una sola vez y solo donde se graba.
 */
let vigilada = false;
function vigilarLaDireccion(): void {
  if (vigilada) return;
  try {
    const historial = window.history;
    for (const paso of ["pushState", "replaceState"] as const) {
      const original = historial[paso];
      historial[paso] = function (this: History, ...datos: Parameters<History["pushState"]>) {
        original.apply(this, datos);
        frenarSiYaLlego();
      };
    }
    vigilada = true;
  } catch {
    // Un historial que no se deja envolver: quedan el aviso de Next y el freno de /pagar al montar.
  }
}

function frenarSiYaLlego(): void {
  try {
    if (rutaSinReplay(window.location.pathname, window.location.search)) detener();
  } catch {
    // Cambiar de pantalla nunca falla por la grabacion.
  }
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
    if (vaSinReplay) detener();
  } catch {
    // Una direccion que no se entiende no es /pagar; y si la grabacion fallo al detenerse, /pagar lo intenta otra vez al montar.
  }
}
