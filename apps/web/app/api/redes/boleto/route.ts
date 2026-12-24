import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { huellaDePase } from "@/lib/redes/cofre";
import { vieneDeSuPagina } from "@/lib/redes/dominio-del-viaje";
import { direccionEnMeta } from "@/lib/redes/meta-login";
import { fechaLarga } from "@/lib/redes/paginas-del-viaje";
import { RE_PASE, claveDe, cookieDeInicio, cookieDeNavegador, nombreDeInicio, sinCookie } from "@/lib/redes/pases-del-viaje";
import { SIN_CACHE, cabeOtro, cuerpoCorto, noExiste, vicinoDelViaje } from "@/lib/redes/ruta-del-viaje";
import { abrirViaje } from "@/lib/redes/viaje";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const cuerpoSchema = z.object({ boleto: z.string().regex(RE_PASE) });
const SE_VENCIO = { error: "Esto se venció. Empieza de nuevo en «Mis redes»." };

const responder = (status: number, cuerpo: object): NextResponse => NextResponse.json(cuerpo, { status, headers: SIN_CACHE });

async function leerBoleto(request: Request): Promise<string | null> {
  try {
    return cuerpoSchema.safeParse(JSON.parse((await cuerpoCorto(request)) ?? "")).data?.boleto ?? null;
  } catch {
    return null;
  }
}

/**
 * POST conectar.vicinomarket.com/api/redes/boleto: cambia el boleto, una sola vez,
 * por la cookie que ata el intento a este navegador, y dice a qué tienda va. Uno de
 * la web solo lo abre el navegador que lo pidió, que tiene la cookie de inicio.
 */
export async function POST(request: NextRequest): Promise<Response> {
  const vicino = vicinoDelViaje(request);
  if (!vicino) return noExiste();
  if (!vieneDeSuPagina(request.headers)) return responder(403, SE_VENCIO);
  if (!(await cabeOtro(request))) return responder(429, { error: "Hay muchas visitas desde tu internet. Espera un minuto y toca Reintentar." });
  const boleto = await leerBoleto(request);
  if (!boleto) return responder(400, SE_VENCIO);

  const estado = huellaDePase(boleto);
  const clave = claveDe(estado);
  const inicio = request.cookies.get(nombreDeInicio(clave))?.value ?? null;
  const abierto = await abrirViaje({ boleto, inicio });
  if (abierto === "sin_base") return responder(503, { error: "No pudimos abrir tu conexión. Inténtalo de nuevo en un momento." });
  if (abierto === "no_vale") return responder(410, SE_VENCIO);

  const { navegador, red, tienda, usuario, desde } = abierto;
  const respuesta = responder(200, { red, tienda, usuario, desde: fechaLarga(desde), destino: direccionEnMeta(red, estado, vicino) });
  respuesta.cookies.set(cookieDeNavegador(clave, navegador));
  if (inicio !== null) respuesta.cookies.set(sinCookie(cookieDeInicio(estado, inicio, new URL(vicino).host)));
  return respuesta;
}
