import { Browser } from "@capacitor/browser";
import { Capacitor } from "@capacitor/core";

/**
 * Lleva a la página donde se da el permiso. En la web es esta misma pestaña: termina
 * cuando la persona regresa con Atrás, y mientras la página se va el botón sigue
 * ocupado. En la app abre encima el navegador del teléfono, como al entrar con Google.
 */
export async function irAlViaje(direccion: string): Promise<void> {
  if (Capacitor.isNativePlatform()) {
    await Browser.open({ url: direccion, presentationStyle: "popover" });
    return;
  }
  const regreso = new Promise<void>((listo) => window.addEventListener("pageshow", () => listo(), { once: true }));
  window.location.assign(direccion);
  await regreso;
}

/** Avisa cada vez que se cierra ese navegador. Devuelve cómo dejar de escuchar. */
export function alCerrarElNavegador(avisar: () => void): () => void {
  if (!Capacitor.isNativePlatform()) return () => {};
  const oyente = Browser.addListener("browserFinished", avisar);
  return () => void oyente.then((puesto) => puesto.remove()).catch(() => {});
}
