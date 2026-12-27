import { cookies } from "next/headers";
import type { NextRequest } from "next/server";
import { marcarVistoHoy } from "@/lib/actividad/marcar-visto";
import { cierreQueRecordar, COOKIE_CIERRE } from "@/lib/auth/aviso-de-cierre";
import { hayCookieDeSesion } from "@/lib/auth/cookie-de-sesion";
import { createClient } from "@/lib/supabase/server";

/**
 * Lo que el proxy (lib/supabase/middleware.ts) deja anotado en cada petición, para una ruta de /api, que no pasa por él: que
 * la sesión se cerró por fuera, para que la pantalla de entrar lo explique, y el día en que alguien entró, si `respuesta`
 * trae de quién es la cuenta. Va después de preguntar por la sesión, porque eso borra la cookie de una que ya no vale.
 */
export async function anotarSinProxy(request: NextRequest, respuesta: object): Promise<void> {
  const puestas = await cookies();
  const quedan = puestas.getAll().map(({ name, value }) => `${name}=${value}`).join("; ");
  const seCerro = hayCookieDeSesion(request.headers.get("cookie") ?? "") && !hayCookieDeSesion(quedan);
  const cierre = cierreQueRecordar(seCerro, request.cookies.get(COOKIE_CIERRE)?.value);
  if (cierre) {
    puestas.set(COOKIE_CIERRE, cierre.valor, { sameSite: "lax", secure: request.nextUrl.protocol === "https:", path: "/", maxAge: cierre.segundos });
  }
  if ("userId" in respuesta && typeof respuesta.userId === "string") {
    marcarVistoHoy(await createClient(), request, { cookies: puestas }, respuesta.userId);
  }
}
