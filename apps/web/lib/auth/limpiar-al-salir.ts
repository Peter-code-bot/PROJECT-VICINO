import { SEARCH_HISTORY_KEY } from "@/hooks/use-search-history";
import { PREFIJO_FUNDACION } from "@/lib/comunidades/fundacion-en-duda";
import { PREFIJO_RESPALDO } from "@/lib/publicaciones/respaldo-de-publicar";
import { clearLocation, RECENT_LOCATIONS_KEY, STORAGE_KEY } from "@/lib/geo/location-storage";

/**
 * Lo que la persona dejó en este teléfono y no es de su cuenta: la zona que eligió
 * (dos cookies y su copia), las zonas recientes y lo último que buscó. Sin esto, quien
 * use después el teléfono lo encuentra. También lo que se quedó a medias en Publicar o al fundar una comunidad.
 *
 * Va solo cuando la sesión sí se cerró o la baja salió bien, y nunca lanza: si el
 * navegador no deja borrar, salir sigue funcionando.
 */
export function limpiarAlSalir(): void {
  try {
    clearLocation();
  } catch {
    // Sigue con lo demás.
  }
  // La copia de la zona se repite: clearLocation la deja si no pudo quitar las cookies.
  for (const clave of [STORAGE_KEY, RECENT_LOCATIONS_KEY, SEARCH_HISTORY_KEY]) {
    try {
      localStorage.removeItem(clave);
    } catch {
      // Navegación privada o almacenamiento bloqueado.
    }
  }
  try {
    // De atrás para adelante: al quitar una, las siguientes se recorren.
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const clave = localStorage.key(i);
      if (clave?.startsWith(PREFIJO_RESPALDO) || clave?.startsWith(PREFIJO_FUNDACION)) localStorage.removeItem(clave);
    }
  } catch {
    // Igual: vence solo en un día.
  }
}
