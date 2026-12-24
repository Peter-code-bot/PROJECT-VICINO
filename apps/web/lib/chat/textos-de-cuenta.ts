/**
 * Los avisos del chat multicuentas, en un solo sitio y letra por letra. Los
 * usan el adaptador de otra cuenta (acciones-de-otra-cuenta.ts) y la
 * interfaz de la bandeja, el chat y la hoja «Cuentas».
 *
 * `nombre` es el de la cuenta tal como se muestra (nombreVisible en
 * lib/cuentas/cambio.ts). Va sin escapar: React lo pinta como texto.
 *
 * Toda etiqueta de conteo de varios termina en «no leídos»; con 1 es «1 no
 * leído». Ninguna termina en «sin leer» (un selector de iOS,
 * span[aria-label$="sin leer"], la reconoceria).
 */

/** El encabezado del chat: con que cuenta se contesta. */
export function respondesComo(nombre: string): string {
  return `Respondes como ${nombre}`;
}

/** El placeholder de la caja de texto en el chat de otra cuenta. */
export function escribeComo(nombre: string): string {
  return `Escribe como ${nombre}…`;
}

/** El inicio de la vista previa de una fila de la bandeja. */
export function paraCuenta(nombre: string): string {
  return `Para ${nombre} · `;
}

/** Lo que pide cambiar de cuenta antes de vender, reportar o abrir un perfil. */
export function cambiaParaHacerlo(nombre: string): string {
  return `Cambia a ${nombre} para hacer esto`;
}

/** El aviso en lugar del estado de ventas, en el chat de otra cuenta. */
export function ventasSeManejanDesde(nombre: string): string {
  return `Las ventas de este chat se manejan desde ${nombre}.`;
}

/** El boton que cambia a la cuenta del chat. */
export function cambiarA(nombre: string): string {
  return `Cambiar a ${nombre}`;
}

/** Para el lector de pantalla mientras se comprueba de quien es la sesion. */
export const COMPROBANDO_LA_CUENTA = "Comprobando la cuenta";

/** El llavero dio la sesion por muerta (un 4xx de Auth) y la cuenta salio de la boveda. */
export function sesionVencida(nombre: string): string {
  return `La sesión de ${nombre} venció. Vuelve a entrar.`;
}

/** Red, 5xx, 429 o tope al cargar la bandeja de una cuenta: se queda y se reintenta. */
export function noPudimosCargar(nombre: string): string {
  return `No pudimos cargar los chats de ${nombre}. Reintentando.`;
}

/** Al final de la lista, si no llego lo que sigue. Debajo va «Reintentar». */
export const NO_LLEGARON_MAS_CHATS = "No pudimos cargar más chats. Inténtalo de nuevo.";

/** La cuenta del chat abierto ya no esta en la boveda del telefono. */
export const CUENTA_YA_NO_ESTA = "Esa cuenta ya no está en este dispositivo.";

/** La etiqueta accesible de un conteo de chats no leidos. */
export function etiquetaNoLeidos(n: number): string {
  if (n === 1) return "1 no leído";
  return `${n} no leídos`;
}
