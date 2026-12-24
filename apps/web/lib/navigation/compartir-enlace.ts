export type ResultadoDeCompartir = "compartido" | "cancelado" | "copiado" | "fallo";

/**
 * Abre la hoja de compartir del teléfono; si no hay o falla, copia el enlace.
 * Devuelve qué pasó para que cada pantalla avise con sus palabras.
 */
export async function compartirEnlace(datos: { title: string; url: string }): Promise<ResultadoDeCompartir> {
  if (typeof navigator.share === "function") {
    try {
      await navigator.share(datos);
      return "compartido";
    } catch (error) {
      // Cerró la hoja: no quería compartir, así que no se copia nada.
      if (error instanceof DOMException && error.name === "AbortError") return "cancelado";
    }
  }
  return copiarEnlace(datos.url);
}

/** Copia el enlace sin abrir la hoja de compartir. */
export async function copiarEnlace(url: string): Promise<"copiado" | "fallo"> {
  try {
    await navigator.clipboard.writeText(url);
    return "copiado";
  } catch {
    return "fallo";
  }
}
