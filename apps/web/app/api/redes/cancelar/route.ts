import type { NextRequest } from "next/server";
import { paginaDeAviso } from "@/lib/pagina-de-aviso";
import { vieneDeSuPagina } from "@/lib/redes/dominio-del-viaje";
import {
  RE_CLAVE, RE_PASE, cookieDeFinal, cookieDeNavegador, leerFinal, nombreDeFinal, nombreDeNavegador, sinCookie, type FinalDelViaje,
} from "@/lib/redes/pases-del-viaje";
import { aListo, cabeOtro, cuerpoCorto, responderPagina, noExiste, vicinoDelViaje } from "@/lib/redes/ruta-del-viaje";
import { cancelarViaje } from "@/lib/redes/viaje";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Cómo queda la página después de tocar «Cancelar». */
function despuesDeCancelar(resultado: Awaited<ReturnType<typeof cancelarViaje>>, como: FinalDelViaje["como"]): FinalDelViaje["como"] {
  if (resultado === "cancelada") return { que: "sin_conectar", motivo: "cancelada" };
  if (resultado === "ya_confirmada") return { que: "ya_confirmada" };
  return como.que === "por_confirmar" ? { ...como, noSeCancelo: true } : como;
}

/**
 * POST conectar.vicinomarket.com/api/redes/cancelar: quien dio el permiso se echa
 * atrás en «Listo», y la llave se tira en ese momento. No hace falta tener cuenta en
 * VICINO: vale la cookie del navegador donde se dio.
 */
export async function POST(request: NextRequest): Promise<Response> {
  if (!vicinoDelViaje(request)) return noExiste();
  if (!vieneDeSuPagina(request.headers)) {
    return responderPagina(paginaDeAviso({ titulo: "No pudimos cancelar", texto: "Vuelve a la página anterior e inténtalo de nuevo." }), 403);
  }
  const clave = new URLSearchParams((await cuerpoCorto(request)) ?? "").get("v") ?? "";
  if (!RE_CLAVE.test(clave)) return aListo(null);
  const navegador = request.cookies.get(nombreDeNavegador(clave))?.value ?? "";
  if (!RE_PASE.test(navegador)) return aListo(clave);

  const resultado = (await cabeOtro(request)) ? await cancelarViaje(navegador) : "sin_base";
  const respuesta = aListo(clave);
  const final = leerFinal(request.cookies.get(nombreDeFinal(clave))?.value);
  if (final) respuesta.cookies.set(cookieDeFinal(clave, { ...final, como: despuesDeCancelar(resultado, final.como) }));
  if (resultado !== "sin_base") respuesta.cookies.set(sinCookie(cookieDeNavegador(clave, navegador)));
  return respuesta;
}
