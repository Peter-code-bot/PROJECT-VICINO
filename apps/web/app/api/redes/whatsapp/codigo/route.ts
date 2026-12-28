import type { NextRequest } from "next/server";
import { z } from "zod";
import { vieneDeSuPagina } from "@/lib/redes/dominio-del-viaje";
import { RE_ESTADO, RE_PASE, claveDe, leerFinal, nombreDeFinal, nombreDeNavegador } from "@/lib/redes/pases-del-viaje";
import { MUCHAS_VISITAS, SE_VENCIO, cabeOtro, leerCuerpo, noExiste, responder, vicinoDelViaje } from "@/lib/redes/ruta-del-viaje";
import { terminarVuelta } from "@/lib/redes/vuelta-de-meta";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** Igual que la vuelta de las otras redes: Meta tiene su propio tope, y lo que sobra es para la base. */
export const maxDuration = 60;

/** Meta no dice cómo es el código. Lo demás que trae su ventana, como el id de la cuenta, no se manda ni se lee. */
const cuerpoSchema = z.object({ estado: z.string().regex(RE_ESTADO), codigo: z.string().regex(/^[!-~]{1,2048}$/) });
const TOPE_DEL_CUERPO = 4_096;

/**
 * POST conectar.vicinomarket.com/api/redes/whatsapp/codigo: el código que la ventana de
 * WhatsApp le dio a la página, que ahí no regresa a ninguna dirección. Vale una vez y solo en
 * el navegador que abrió el boleto. Contesta nada más con qué clave se ve «Listo», que es
 * quien dice cómo terminó. Si no va a tener nada que enseñar, contesta que se venció.
 */
export async function POST(request: NextRequest): Promise<Response> {
  const vicino = vicinoDelViaje(request);
  if (!vicino) return noExiste();
  if (!vieneDeSuPagina(request.headers)) return responder(403, SE_VENCIO);
  if (!(await cabeOtro(request))) return responder(429, MUCHAS_VISITAS);
  const cuerpo = await leerCuerpo(request, cuerpoSchema, TOPE_DEL_CUERPO);
  if (!cuerpo) return responder(400, SE_VENCIO);

  const { estado, codigo } = cuerpo;
  const clave = claveDe(estado);
  const navegador = request.cookies.get(nombreDeNavegador(clave))?.value ?? "";
  const cookies = RE_PASE.test(navegador)
    ? await terminarVuelta({ estado, navegador, vicino, redes: ["whatsapp"], trajo: { codigo } })
    : "no_vale";
  // El código no se gastó: la página lo puede mandar otra vez.
  if (cookies === "sin_base") return responder(503, { error: "No pudimos terminar tu conexión. Inténtalo de nuevo en un momento." });
  if (cookies === "no_vale") {
    // Si llegó dos veces, este navegador ya tiene cómo terminó. Si no lo tiene, ya pasó el tiempo, no
    // cuadra, o la respuesta de antes se perdió en el camino: hay que empezar de nuevo.
    const yaTermino = leerFinal(request.cookies.get(nombreDeFinal(clave))?.value) !== null;
    return yaTermino ? responder(200, { clave }) : responder(410, SE_VENCIO);
  }
  const respuesta = responder(200, { clave });
  for (const cookie of cookies) respuesta.cookies.set(cookie);
  return respuesta;
}
