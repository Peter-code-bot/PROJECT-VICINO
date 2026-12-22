import { toast } from "sonner";
import { MENSAJE_OTRA_VERSION, MENSAJE_SIN_RESPUESTA } from "@/lib/sin-lanzar";

/** Hay que leer el motivo y decidir si se recarga: los 4 s de costumbre no alcanzan. */
const TIEMPO_PARA_ACTUALIZAR_MS = 10_000;

/**
 * Aviso flotante de una acción que falló. Si no se sabe si el cambio se hizo, o
 * si la página es de una versión anterior, trae un botón para recargar: el texto
 * lo pide y dentro de la app casi ninguna pantalla tiene con qué.
 *
 * Donde se pueda estar escribiendo algo va `toast.error`: recargar lo borraría.
 */
export function avisarError(mensaje: string): void {
  if (mensaje !== MENSAJE_SIN_RESPUESTA && mensaje !== MENSAJE_OTRA_VERSION) {
    toast.error(mensaje);
    return;
  }
  toast.error(mensaje, {
    duration: TIEMPO_PARA_ACTUALIZAR_MS,
    action: { label: "Actualizar", onClick: () => window.location.reload() },
  });
}
