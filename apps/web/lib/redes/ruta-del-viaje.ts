import "server-only";

/** Lo que comparten las rutas de conectar.vicinomarket.com. */
import { NextResponse, type NextRequest } from "next/server";
import type { z } from "zod";
import { cubetaPorIp } from "@/lib/cubeta-ip";
import { enforce, getClientIp, viajeDeRedRateLimit } from "@/lib/rate-limit";
import { CONECTAR_REDES_ACTIVO } from "./bandera-conectar";
import { lugarDeLaPeticion, origenDeVicino } from "./dominio-del-viaje";

/** Aquí todo es de una sola persona y de una sola vez. */
export const SIN_CACHE = { "Cache-Control": "private, no-store" };

/**
 * El VICINO al que se regresa, o null si la petición no es del viaje. Cada ruta lo
 * pregunta aunque proxy.ts ya lo haya decidido: no depende de que corra delante.
 */
export function vicinoDelViaje(request: NextRequest): string | null {
  const host = request.headers.get("host");
  const lugar = lugarDeLaPeticion({ host, ruta: request.nextUrl.pathname, activo: CONECTAR_REDES_ACTIVO });
  return lugar === "viaje" ? origenDeVicino(host) : null;
}

export const noExiste = (): NextResponse => new NextResponse(null, { status: 404, headers: SIN_CACHE });

export const responderPagina = (html: string, status = 200): NextResponse =>
  new NextResponse(html, { status, headers: { ...SIN_CACHE, "Content-Type": "text/html; charset=utf-8" } });

/**
 * A «Listo». La dirección va sin dominio porque en `next dev` request.url no dice el
 * que se pidió, y siempre es esta: nada de lo que trae la petición la cambia.
 */
export const aListo = (clave: string | null): NextResponse =>
  new NextResponse(null, { status: 303, headers: { ...SIN_CACHE, Location: clave === null ? "/conectar/listo" : `/conectar/listo?v=${clave}` } });

/** Lo que contesta una ruta que llama un guion de la página. */
export const responder = (status: number, cuerpo: object): NextResponse => NextResponse.json(cuerpo, { status, headers: SIN_CACHE });

export const SE_VENCIO = { error: "Esto se venció. Empieza de nuevo en «Mis redes»." };
export const MUCHAS_VISITAS = { error: "Hay muchas visitas desde tu internet. Espera un minuto y toca Reintentar." };

export async function cabeOtro(request: NextRequest): Promise<boolean> {
  return (await enforce(viajeDeRedRateLimit, cubetaPorIp("viaje", getClientIp(request.headers)))).ok;
}

/** En caracteres. Lo más largo que casi todas reciben es un boleto en JSON. */
const TOPE_DE_CUERPO = 1_024;

/** El cuerpo como texto, o null si no hay o pasa del tope: se corta sin juntarlo entero. */
export async function cuerpoCorto(request: Request, tope = TOPE_DE_CUERPO): Promise<string | null> {
  const lector = request.body?.getReader();
  if (!lector) return null;
  const decodificador = new TextDecoder();
  let texto = "";
  try {
    for (;;) {
      const { done, value } = await lector.read();
      if (done) return texto + decodificador.decode();
      texto += decodificador.decode(value, { stream: true });
      if (texto.length > tope) {
        await lector.cancel().catch(() => undefined);
        return null;
      }
    }
  } catch {
    return null;
  }
}

/** Lo que mandó la página en JSON, o null si no tiene esa forma. */
export async function leerCuerpo<T>(request: Request, schema: z.ZodType<T>, tope?: number): Promise<T | null> {
  try {
    return schema.safeParse(JSON.parse((await cuerpoCorto(request, tope)) ?? "")).data ?? null;
  } catch {
    return null;
  }
}
