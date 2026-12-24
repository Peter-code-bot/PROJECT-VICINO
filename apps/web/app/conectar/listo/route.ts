import type { NextRequest } from "next/server";
import { paginaDeFinal, paginaSinFinal } from "@/lib/redes/paginas-del-viaje";
import { RE_CLAVE, leerFinal, nombreDeFinal } from "@/lib/redes/pases-del-viaje";
import { responderPagina, noExiste, vicinoDelViaje } from "@/lib/redes/ruta-del-viaje";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET conectar.vicinomarket.com/conectar/listo?v=…: cómo terminó. Todo sale de la
 * cookie de ese intento; `v` solo dice de cuál.
 */
export async function GET(request: NextRequest): Promise<Response> {
  const vicino = vicinoDelViaje(request);
  if (!vicino) return noExiste();
  const clave = request.nextUrl.searchParams.get("v") ?? "";
  const final = RE_CLAVE.test(clave) ? leerFinal(request.cookies.get(nombreDeFinal(clave))?.value) : null;
  return responderPagina(final ? paginaDeFinal({ final, clave, vicino }) : paginaSinFinal({ vicino }));
}
