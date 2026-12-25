import type { NextRequest } from "next/server";
import { z } from "zod";
import { huellaDePase } from "@/lib/redes/cofre";
import { vieneDeSuPagina } from "@/lib/redes/dominio-del-viaje";
import { direccionEnMeta, ventanaDeWhatsApp } from "@/lib/redes/meta-login";
import { fechaLarga } from "@/lib/redes/paginas-del-viaje";
import { RE_PASE, claveDe, cookieDeInicio, cookieDeNavegador, nombreDeInicio, sinCookie } from "@/lib/redes/pases-del-viaje";
import { MUCHAS_VISITAS, SE_VENCIO, cabeOtro, leerCuerpo, noExiste, responder, vicinoDelViaje } from "@/lib/redes/ruta-del-viaje";
import { abrirViaje } from "@/lib/redes/viaje";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const cuerpoSchema = z.object({ boleto: z.string().regex(RE_PASE) });

/**
 * POST conectar.vicinomarket.com/api/redes/boleto: cambia el boleto, una sola vez,
 * por la cookie que ata el intento a este navegador, y dice a qué tienda va y cómo se
 * abre la ventana de Meta. Uno de la web solo lo abre el navegador que lo pidió, que
 * tiene la cookie de inicio.
 */
export async function POST(request: NextRequest): Promise<Response> {
  const vicino = vicinoDelViaje(request);
  if (!vicino) return noExiste();
  if (!vieneDeSuPagina(request.headers)) return responder(403, SE_VENCIO);
  if (!(await cabeOtro(request))) return responder(429, MUCHAS_VISITAS);
  const boleto = (await leerCuerpo(request, cuerpoSchema))?.boleto;
  if (!boleto) return responder(400, SE_VENCIO);

  const estado = huellaDePase(boleto);
  const clave = claveDe(estado);
  const inicio = request.cookies.get(nombreDeInicio(clave))?.value ?? null;
  const abierto = await abrirViaje({ boleto, inicio });
  if (abierto === "sin_base") return responder(503, { error: "No pudimos abrir tu conexión. Inténtalo de nuevo en un momento." });
  if (abierto === "no_vale") return responder(410, SE_VENCIO);

  const { navegador, red, tienda, usuario, desde } = abierto;
  const seAbre = red === "whatsapp" ? { ventana: ventanaDeWhatsApp(estado, vicino) } : { destino: direccionEnMeta(red, estado, vicino) };
  const respuesta = responder(200, { red, tienda, usuario, desde: fechaLarga(desde), ...seAbre });
  respuesta.cookies.set(cookieDeNavegador(clave, navegador));
  if (inicio !== null) respuesta.cookies.set(sinCookie(cookieDeInicio(estado, inicio, new URL(vicino).host)));
  return respuesta;
}
