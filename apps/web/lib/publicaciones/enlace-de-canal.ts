/** Donde va a poner quien vende el enlace o el QR de su publicacion. */
export const CANALES = [
  { id: "instagram", nombre: "Instagram" },
  { id: "facebook", nombre: "Facebook" },
  { id: "whatsapp", nombre: "WhatsApp" },
  { id: "impreso", nombre: "Impreso" },
  { id: "otro", nombre: "Otro" },
] as const;

export type Canal = (typeof CANALES)[number]["id"];

export function esCanal(valor: string | null): valor is Canal {
  return CANALES.some(({ id }) => id === valor);
}

/**
 * La direccion de una publicacion con el canal puesto. El canal solo viaja en la direccion: no se guarda
 * quien la abrio, y la canonica de la pagina va sin el. utm_source porque lo entiende cualquier contador
 * de visitas y el modo sin conexion ya lo ignora.
 */
export function enlaceDeCanal(ruta: string, canal: Canal): string {
  // Solo el camino: ni otro sitio (//ajeno.com), ni parametros de quien esta viendo su publicacion.
  const { pathname } = new URL(ruta, "https://vicino.invalid");
  // El mismo origen que los enlaces de invitacion: un QR impreso tiene que abrir siempre el sitio publico.
  // Se lee aqui y no al cargar el archivo, porque cada ficha lo carga solo para reconocer el canal.
  const enlace = new URL(process.env.NEXT_PUBLIC_SITE_URL ?? "https://vicinomarket.com");
  enlace.pathname = pathname;
  enlace.search = `utm_source=${canal}`;
  return enlace.href;
}
