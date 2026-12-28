/**
 * Bandera de «Mis redes»: la pantalla donde quien vende conecta su Instagram, su
 * Messenger y su WhatsApp.
 *
 * Es NEXT_PUBLIC como la de la bandeja de WhatsApp (lib/whatsapp/bandera.ts): el
 * servidor y el navegador ven el MISMO valor, horneado en el build, y no revela
 * nada, solo si la pantalla existe. Solo la cadena "1" la enciende; cualquier
 * otra cosa la deja apagada.
 */
export const CONECTAR_REDES_ACTIVO = process.env.NEXT_PUBLIC_VICINO_CONECTAR_REDES === "1";
