/**
 * El aviso de una pagina que no se pudo cargar, letra por letra. Lo pintan
 * app/error.tsx, el limite de error de la app, y el chat de otra cuenta cuando
 * no lo pudo abrir (app/(marketplace)/chat/[id]/chat-de-otra-cuenta.tsx).
 */
export const PAGINA_NO_CARGO = {
  titulo: "No pudimos cargar esta página",
  detalle: "Comprueba tu conexión e intenta de nuevo.",
} as const;
