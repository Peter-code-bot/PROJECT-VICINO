import { CABECERAS_NO_EXISTE, pngDelEnlace } from "@/lib/comunidades/qr-invitacion";
import { enlaceDeCanal, esCanal } from "./enlace-de-canal";

/** El titulo cabe en 120 letras; un dibujo de miles no entra en un QR. */
const RUTA_MAXIMA = 500;

/**
 * El PNG del QR de una publicacion (/[categoria]/[slug]/qr?canal=…). Lo abre la app, que no puede bajar una
 * imagen hecha en la pagina. No consulta si la publicacion existe: solo dibuja una direccion de VICINO.
 */
export async function respuestaQrDeCanal(ruta: string, canal: string | null): Promise<Response> {
  if (!esCanal(canal) || ruta.length > RUTA_MAXIMA) {
    return Response.json({ code: "not_available" }, { status: 404, headers: CABECERAS_NO_EXISTE });
  }
  return pngDelEnlace(enlaceDeCanal(ruta, canal), `publicacion-vicino-${canal}.png`);
}
