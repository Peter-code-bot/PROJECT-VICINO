import { toast } from "sonner";
import { irAEntrar, seCerroLaSesion } from "@/lib/auth/sesion-cerrada";
import { MENSAJE_OTRA_VERSION } from "@/lib/sin-lanzar";

/** Hay que leer el motivo y decidir si se recarga: los 4 s de costumbre no alcanzan. */
const TIEMPO_PARA_ACTUALIZAR_MS = 10_000;

/**
 * Un diálogo abierto apaga los toques fuera de él: sin esto, el primero solo lo cierra.
 * Solo mientras el aviso se ve: detrás de otro, recibiría los toques dados en ese otro.
 */
const SE_PUEDE_TOCAR = "data-[front=true]:pointer-events-auto data-[expanded=true]:pointer-events-auto";

/** Lo que contestan las acciones del servidor cuando no hay sesión. */
const PIDE_SESION = /^(No autenticado|Inicia sesión para )/;

export const SESION_CERRADA = "Tu sesión se cerró. Entra otra vez para continuar.";

/** El aviso de que hay que entrar, con el botón que regresa a esta pantalla. `id`: el aviso que reemplaza. */
export function avisarSesionCerrada(id?: string | number): void {
  toast.error(SESION_CERRADA, {
    id,
    duration: TIEMPO_PARA_ACTUALIZAR_MS,
    action: { label: "Entrar", onClick: irAEntrar },
    className: SE_PUEDE_TOCAR,
  });
}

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
 * Aviso flotante de una acción que falló. Si el texto pide recargar, trae el botón. Si
 * falló porque la sesión se cerró, lo dice y deja entrar: repetir no serviría.
 * Para un error pintado en la pantalla está `BotonActualizar`.
 *
 * Donde se pueda estar escribiendo algo va `toast.error`, porque recargar lo borraría,
 * salvo que lo escrito sobreviva a la recarga (`lib/comunidades/borrador-descripcion.ts`).
 */
export function avisarError(mensaje: string): void {
  if (PIDE_SESION.test(mensaje)) {
    avisarSesionCerrada();
    return;
  }
  const id = pideActualizar(mensaje)
    ? toast.error(mensaje, {
        duration: TIEMPO_PARA_ACTUALIZAR_MS,
        action: { label: "Actualizar", onClick: () => window.location.reload() },
        className: SE_PUEDE_TOCAR,
      })
    : toast.error(mensaje);
  if (mensaje === MENSAJE_OTRA_VERSION) return;
  void seCerroLaSesion().then((cerrada) => {
    if (cerrada) avisarSesionCerrada(id);
  });
}
