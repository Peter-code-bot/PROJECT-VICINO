import { descartarFotos } from "@/app/(marketplace)/comunidades/acciones-fotos";
import { esFalloDeRed } from "@/lib/net/fallo-de-red";
import { reportarError } from "@/lib/observability/reportar";

/**
 * Pide al servidor que quite fotos ya subidas que no se van a usar. No lanza y no
 * dice como termino: es limpieza, y quien la pide ya no necesita esas fotos.
 */
export async function descartarFotosDeComunidad(rutas: string[]): Promise<void> {
  if (rutas.length === 0) return;
  try {
    await descartarFotos(rutas);
  } catch (error) {
    if (!esFalloDeRed(error)) reportarError(error, { tags: { action: "descartar_fotos_de_comunidad", area: "comunidades" } });
  }
}
