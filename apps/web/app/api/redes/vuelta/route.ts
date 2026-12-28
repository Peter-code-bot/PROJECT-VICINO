import type { NextRequest } from "next/server";
import { RE_ESTADO, RE_PASE, claveDe, nombreDeNavegador } from "@/lib/redes/pases-del-viaje";
import { aListo, cabeOtro, noExiste, vicinoDelViaje } from "@/lib/redes/ruta-del-viaje";
import { terminarVuelta } from "@/lib/redes/vuelta-de-meta";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** Meta tiene su propio tope (TOPE_CON_META_MS, en meta-login.ts); lo que sobra es para la base. */
export const maxDuration = 60;

/**
 * GET conectar.vicinomarket.com/api/redes/vuelta?state=…&code=…: a donde regresa la
 * ventana de Instagram o de Messenger. Vale una vez y solo en el navegador que abrió el
 * boleto. Siempre manda a «Listo»; a dónde se vuelve desde ahí lo dice la base.
 */
export async function GET(request: NextRequest): Promise<Response> {
  const vicino = vicinoDelViaje(request);
  if (!vicino) return noExiste();
  const { searchParams: parametros } = request.nextUrl;
  const estado = parametros.get("state") ?? "";
  if (!RE_ESTADO.test(estado)) return aListo(null);
  const clave = claveDe(estado);
  const navegador = request.cookies.get(nombreDeNavegador(clave))?.value ?? "";
  if (!RE_PASE.test(navegador) || !(await cabeOtro(request))) return aListo(clave);

  // De lo que trae la dirección solo cuentan `code` y si la persona dijo que no.
  const codigo = parametros.get("code");
  const trajo = parametros.get("error") === "access_denied" ? "cancelada" : codigo ? { codigo } : null;
  const cookies = await terminarVuelta({ estado, navegador, vicino, redes: ["instagram", "messenger"], trajo });
  const respuesta = aListo(clave);
  // Si no cuadra, o es la misma vuelta recargada, «Listo» enseña lo que ya hubiera de ese intento.
  if (typeof cookies !== "string") for (const cookie of cookies) respuesta.cookies.set(cookie);
  return respuesta;
}
