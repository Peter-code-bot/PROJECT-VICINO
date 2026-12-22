import { toast } from "sonner";

/** Hay que leer el motivo y decidir si se recarga: los 4 s de costumbre no alcanzan. */
const TIEMPO_PARA_ACTUALIZAR_MS = 10_000;

/**
 * El aviso le pide a la persona que recargue. Dentro de la app casi ninguna pantalla tiene
 * con qué, así que hay que darle el botón. Se mira el texto porque muchas acciones
 * contestan solo eso: `{ error: "… Recarga la página." }`. Cuenta la orden completa, no la
 * palabra: «Tu recarga no se registró» habla de otra cosa.
 */
export function pideActualizar(mensaje: string): boolean {
  return /\b(recarga (la (página|pantalla)|y revisa|antes de)|actualiza la página|actualízala)\b/i.test(mensaje);
}

/**
 * Aviso flotante de una acción que falló. Si el texto pide recargar, trae el botón.
 * Para un error pintado en la pantalla está `BotonActualizar`.
 *
 * Donde se pueda estar escribiendo algo va `toast.error`, porque recargar lo borraría,
 * salvo que lo escrito sobreviva a la recarga (`lib/comunidades/borrador-descripcion.ts`).
 */
export function avisarError(mensaje: string): void {
  if (!pideActualizar(mensaje)) {
    toast.error(mensaje);
    return;
  }
  toast.error(mensaje, {
    duration: TIEMPO_PARA_ACTUALIZAR_MS,
    action: { label: "Actualizar", onClick: () => window.location.reload() },
    // Un diálogo abierto apaga los toques fuera de él: sin esto, el primero solo lo cierra.
    // Solo mientras el aviso se ve: detrás de otro, recibiría los toques dados en ese otro.
    className: "data-[front=true]:pointer-events-auto data-[expanded=true]:pointer-events-auto",
  });
}
