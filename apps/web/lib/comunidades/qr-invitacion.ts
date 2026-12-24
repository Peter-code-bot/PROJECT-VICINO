import QRCode from "qrcode";
import { enlaceInvitacion, normalizarTokenInvitacion } from "./invitaciones";

/**
 * El PNG del QR de un enlace de invitacion (/comunidades/unirse/[token]/qr).
 *
 * Funcion pura a proposito: no toca Supabase ni la peticion, asi que se prueba
 * sin una ruta con corchetes y sin mocks. El freno por IP vive en el GET de la
 * ruta, antes de llamar aqui.
 *
 * No consulta si el enlace existe: el QR solo dibuja una URL que quien lo pide
 * ya tiene. Asi la ruta tampoco sirve para preguntar que tokens son reales.
 *
 * `private`: el QR lleva el token, y una cache compartida (CDN, proxy) no debe
 * guardarlo. Un dia en el navegador basta; el token no cambia.
 */
const CABECERAS_PNG = {
  "Content-Type": "image/png",
  "Cache-Control": "private, max-age=86400",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex",
} as const;

/** Sin cache: un 404 no se queda un dia en el navegador. No repite la URL. */
export const CABECERAS_NO_EXISTE = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex",
} as const;

/** El dibujo, para cualquier enlace propio. `archivo` es de esta app, nunca de la peticion. */
export async function pngDelEnlace(enlace: string, archivo: string): Promise<Response> {
  const png = await QRCode.toBuffer(enlace, {
    margin: 2,
    width: 720,
    errorCorrectionLevel: "M",
  });
  // Copia a un Uint8Array propio: el Buffer de Node no siempre encaja en BodyInit.
  return new Response(new Uint8Array(png), {
    status: 200,
    headers: { ...CABECERAS_PNG, "Content-Disposition": `inline; filename="${archivo}"` },
  });
}

export async function respuestaQrInvitacion(tokenCrudo: string): Promise<Response> {
  const token = normalizarTokenInvitacion(tokenCrudo);
  if (!token) {
    return Response.json({ code: "not_available" }, { status: 404, headers: CABECERAS_NO_EXISTE });
  }
  return pngDelEnlace(enlaceInvitacion(token), "invitacion-vicino.png");
}
