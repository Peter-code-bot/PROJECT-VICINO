/**
 * El aviso de una pagina que no se pudo cargar, letra por letra. Lo pintan
 * app/error.tsx, el limite de error de la app, y el chat de otra cuenta cuando
 * no lo pudo abrir (app/(marketplace)/chat/[id]/chat-de-otra-cuenta.tsx).
 */
export const PAGINA_NO_CARGO = {
  titulo: "No pudimos cargar esta página",
  detalle: "Comprueba tu conexión e intenta de nuevo.",
} as const;

/** Quien negó el permiso ya no vuelve a ver la pregunta del teléfono: hay que decirle dónde se cambia y que hay otra forma. */
const sinPermisoDeUbicacion = (otraForma: string) => `No tenemos permiso para usar tu ubicación. Actívalo en los ajustes de tu teléfono o ${otraForma} a mano.`;
export const SIN_PERMISO_DE_UBICACION = sinPermisoDeUbicacion("elige tu zona");
export const SIN_PERMISO_PARA_EL_CENTRO = sinPermisoDeUbicacion("mueve el mapa");
