/**
 * Abre el alta del vendedor en las paginas del proveedor (KYC y RFC viven alla).
 *
 * - Web: se navega a la URL; el proveedor regresa a /vender/pagos?volver=1 y la
 *   pantalla pide el estado.
 * - Capacitor (B12): un navegador del sistema (@capacitor/browser) y, cuando se
 *   cierra, `alVolver` una sola vez para pedir el estado; el oyente se quita.
 *
 * La pantalla nunca toma el id de la cuenta de la URL de regreso: el estado lo
 * lee la Edge Function en el servidor. Las dependencias se inyectan para poder
 * probar esto sin Capacitor ni navegador.
 */
export async function abrirAlta(
  url: string,
  d: {
    esNativo: boolean;
    abrirNavegador: (u: string) => Promise<void>;
    alCerrarNavegador: (cb: () => void) => Promise<() => void>;
    irA: (u: string) => void;
    alVolver: () => void;
  },
): Promise<void> {
  // La URL la arma la Edge Function, pero lo que se abre en un navegador tiene
  // que ser https: un javascript: o un data: no sale de aqui.
  if (!urlDeAltaValida(url)) throw new Error("url_de_alta_invalida");
  if (!d.esNativo) {
    d.irA(url);
    return;
  }
  let quitar: (() => void) | null = null;
  let avisado = false;
  quitar = await d.alCerrarNavegador(() => {
    if (avisado) return;
    avisado = true;
    quitar?.();
    d.alVolver();
  });
  try {
    await d.abrirNavegador(url);
  } catch (error) {
    // Si el navegador no abrio, nadie lo va a cerrar: el oyente sobra.
    avisado = true;
    quitar();
    throw error;
  }
}

export function urlDeAltaValida(url: string): boolean {
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
}
