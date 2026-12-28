import { type NextRequest, NextResponse } from "next/server";
import { updateSession } from "@/lib/supabase/middleware";
import { direccionNormal } from "@/lib/navigation/direccion-normal";
import { paginaConLimite, type PrefijoDeLimite } from "@/lib/pagina-con-limite";
import { paginaDeAviso } from "@/lib/pagina-de-aviso";
import { CONECTAR_REDES_ACTIVO } from "@/lib/redes/bandera-conectar";
import { escribeDesdeOtroSubdominio, lugarDeLaPeticion, origenDeVicino } from "@/lib/redes/dominio-del-viaje";
import {
  oauthCallbackRateLimit,
  paginaRateLimit,
  unirseRateLimit,
  check,
  getClientIp,
} from "@/lib/rate-limit";

// MED-3 (CODEX Tanda A SEC/AUTH follow-up): replace the previous plain-text
// 429 response ("Demasiadas solicitudes...") with the same 303 redirect +
// Cache-Control contract that apps/web/app/auth/callback-server/route.ts
// uses for failed OAuth code exchanges. A raw 429 tab with body text was a
// UX dead end -- the user landed on a stranded error page with no path
// forward. The redirect lands them on /login where the rest of the auth
// surface (sign-in form, recover link, register link) is present.
//
// The redirect uses status 303 (See Other, RFC 6749 recommendation for
// OAuth PRG) and Cache-Control: private, no-store -- mirrors the
// callback-server contract so a cached error redirect cannot replay.
// /login?error=too_many_requests is the query convention the auth surface
// already uses (oauth-url-listener.tsx redirects with ?error= for
// auth_callback_failed). `/login` maps known error codes (`too_many_requests`,
// `access_denied`, `auth_callback_failed`) and safely ignores raw query text.
function tooManyRequests(request: NextRequest): NextResponse {
  const url = request.nextUrl.clone();
  url.pathname = "/login";
  url.search = "?error=too_many_requests";
  return NextResponse.redirect(url, {
    status: 303 as const,
    headers: { "Cache-Control": "private, no-store" },
  });
}

/**
 * El limitador de cada cubo de paginaConLimite. Por que cada uno, en el
 * comentario del limite de paginas dentro de proxy(). Un cubo nuevo en
 * PrefijoDeLimite no compila sin el suyo.
 */
const LIMITE_DEL_CUBO = {
  pagina: paginaRateLimit,
  unirse: unirseRateLimit,
} satisfies Record<PrefijoDeLimite, unknown>;

export async function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname;
  const host = request.headers.get("host");

  // conectar.vicinomarket.com y sus direcciones ("Mis redes"). Va primero y con
  // la bandera como este: en ese dominio no hay sesion ni sitio que servir, solo
  // lo de su lista, y esa lista no existe en ningun otro.
  const lugar = lugarDeLaPeticion({ host, ruta: path, activo: CONECTAR_REDES_ACTIVO });
  if (lugar === "no_existe") return noExiste(host);
  if (lugar === "viaje") return NextResponse.next();

  // Desde que conectar. sirve paginas, nadie escribe en VICINO desde otro
  // subdominio. Con la bandera apagada ese dominio solo contesta 404: no hay de
  // donde venir, y la web de hoy queda igual.
  if (
    CONECTAR_REDES_ACTIVO &&
    escribeDesdeOtroSubdominio({
      metodo: request.method,
      host,
      origen: request.headers.get("origin"),
      sitio: request.headers.get("sec-fetch-site"),
    })
  ) {
    return deOtroSubdominio();
  }

  // De /api aqui solo llega lo que nombran las entradas con condicion del
  // matcher, por las dos reglas de arriba. Cada ruta resuelve su propia sesion.
  if (path === "/api" || path.startsWith("/api/")) return NextResponse.next();

  // /termino%73 es /terminos. Antes que nada de lo de abajo, que decide por el nombre de la pagina.
  const normal = request.method === "GET" || request.method === "HEAD" ? direccionNormal(path) : null;
  if (normal) {
    const url = request.nextUrl.clone();
    url.pathname = normal;
    return NextResponse.redirect(url, 308);
  }

  // OAuth and recovery callbacks get their own permissive tier (20/min IP)
  // so a legitimate Supabase OAuth retry storm doesn't lock the user out
  // mid-auth. Same tier covers password-recovery email clicks (which now
  // also land on /auth/callback-server after the forgot-password fix).
  //
  // Password-based auth (signInWithPassword, signUp, resetPasswordForEmail)
  // is throttled inside the server actions in app/(auth)/actions.ts — NOT
  // here at the page level. A middleware tier on /login page loads is
  // bypassable (the supabase-js client posts to *.supabase.co directly,
  // never through Next) and would lock legitimate users out after 5 page
  // navigations.
  //
  // Path: /auth/callback-server is the actual server route handler that
  // runs exchangeCodeForSession. /auth/callback (without -server) is the
  // client loader page used as an APK safety net (no code exchange there),
  // so rate-limiting that path achieved nothing. Pre-fix the path was
  // wrong; PKCE single-use mitigated abuse but the guard was idle.
  if (path === "/auth/callback-server") {
    const ip = getClientIp(request.headers);
    const { success } = await check(oauthCallbackRateLimit, ip);
    if (!success) return tooManyRequests(request);
  }

  // Las dos superficies mas caras del sitio, y las unicas dos que no tenian
  // cuota en ninguna capa.
  //
  // El home hace en su primer render una RPC de 150 filas con dos subconsultas
  // JSONB por fila, otra de 20 para "Cerca de ti", el getUser, el perfil y la
  // verificacion. /buscar suma un ilike '%...%' sobre profiles por cada
  // termino distinto. Y el unico guard de lectura pesada que existia
  // (getMoreFeedProducts) protege la pagina 2 en adelante: la 1, que es la
  // cara, estaba abierta a un bucle de curl.
  //
  // Va AQUI y no dentro de las paginas por dos razones. Cortar en el
  // middleware ahorra el render entero, no solo las consultas; y el matcher
  // compilado lleva el sufijo de RSC, asi que esto cubre tambien la navegacion
  // por cliente y los prefetch, que cuestan lo mismo que una visita.
  //
  // Identificador propio (`pagina:`) y no `feed:` ni `read:`: son cubos
  // distintos a proposito, con el mismo criterio que ya documenta
  // (marketplace)/actions.ts — raspar el feed no debe dejar sin home a quien
  // comparte NAT.
  //
  // /comunidades va en ese mismo cubo: se abre sin cuenta y termina en el home.
  //
  // La pagina de un enlace de invitacion (/comunidades/unirse/<token>) entra
  // con la misma respuesta, en su propio cubo (`unirse:`) y por la misma
  // razon: es publica, cada carga con un token de forma valida lee la base, y
  // un bucle sobre ella no debe dejar sin home a quien comparte NAT. La clave
  // es el prefijo y la IP, nunca el token. Que rutas cuentan y en que cubo lo
  // decide paginaConLimite (lib/pagina-con-limite.ts).
  //
  // Cada cubo tiene su limitador (LIMITE_DEL_CUBO), los dos de 300/min por IP.
  // El de `pagina:` es paginaRateLimit. Es holgado a proposito: una IP no es
  // una persona (Telcel e Izzi meten barrios enteros detras del mismo NAT). Si
  // aparecieran falsos positivos, el arreglo es subir el tope, no volver a
  // dejarlo pasar. La invitacion usa unirseRateLimit: en un evento la sala
  // entera abre el mismo enlace detras de la misma Wi-Fi (el detalle de los
  // dos esta junto a cada limitador, en lib/rate-limit.ts).
  //
  // Esto solo es un no-op si falta UPSTASH_REDIS_REST_URL o
  // UPSTASH_REDIS_REST_TOKEN: entonces los limitadores valen null y check()
  // devuelve success siempre. En produccion no pueden faltar: sin ellas el
  // build de produccion falla (apps/web/scripts/check-rate-limit-env.mjs, que
  // corre el script build de apps/web), asi que en produccion el limite esta
  // activo.
  const prefijo = paginaConLimite(path);
  if (prefijo) {
    const ip = getClientIp(request.headers);
    const { success } = await check(LIMITE_DEL_CUBO[prefijo], `${prefijo}:${ip}`);
    // La direccion de una invitacion lleva su token: esa pagina va sin boton.
    if (!success) return demasiadasPaginas(prefijo === "pagina" ? path + request.nextUrl.search : undefined);
  }

  return await updateSession(request);
}

/**
 * 429 para las paginas publicas.
 *
 * NO reusa tooManyRequests(): ese redirige a /login, que para un rastreador en
 * el home no tiene ningun sentido, y para una persona seria peor todavia —
 * mandarla a iniciar sesion cuando lo que pasa es que hay que esperar un
 * minuto. Aqui se responde en el sitio, con Retry-After y una pagina minima
 * que se explica: la misma del 503 de updateSession (lib/pagina-de-aviso.ts).
 */
function demasiadasPaginas(reintentar?: string): NextResponse {
  return new NextResponse(
    paginaDeAviso({
      titulo: "Demasiadas solicitudes",
      texto: "Hemos recibido muchas peticiones desde tu conexión. Espera un minuto y vuelve a intentarlo.",
      reintentar,
    }),
    {
      status: 429,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Retry-After": "60",
        "Cache-Control": "private, no-store",
      },
    },
  );
}

/** Una direccion que en este dominio no existe. Desde conectar. se regresa al sitio; en los demas, a su propio inicio. */
function noExiste(host: string | null): NextResponse {
  return new NextResponse(
    paginaDeAviso({
      titulo: "Esta página no existe",
      texto: "Revisa la dirección, o vuelve a VICINO y empieza desde ahí.",
      volver: `${origenDeVicino(host) ?? ""}/`,
    }),
    {
      status: 404,
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store" },
    },
  );
}

function deOtroSubdominio(): NextResponse {
  return NextResponse.json(
    { error: "No pudimos hacer lo que pediste. Vuelve a VICINO e inténtalo desde ahí." },
    { status: 403, headers: { "Cache-Control": "private, no-store" } },
  );
}

export const config = {
  matcher: [
    /*
     * Lo que NO casa aqui se ahorra el proxy entero, y con el la llamada de red
     * que updateSession hace a supabase.auth.getUser() en CADA peticion.
     *
     * Importa mas de lo que parece: el matcher compilado lleva un sufijo
     * opcional (.json|.rsc|.segments/....segment.rsc), asi que tambien casaba
     * cada peticion RSC y cada prefetch por segmento, no solo la navegacion
     * visible. Cada envio a Sentry por /sentry-tunnel pagaba tambien su getUser,
     * pese a que next.config.ts afirmaba que esa ruta estaba excluida.
     *
     * La semantica de autenticacion NO cambia: las rutas que updateSession
     * vigila (/login, /register, /perfil, /historial, /favoritos,
     * /notificaciones, /vender, /seller, /admin) y /auth/callback-server siguen
     * pasando por aqui, igual que el resto de paginas. Lo que sale es lo que
     * nunca fue una navegacion:
     *   - api: cada route handler resuelve su propia autenticacion, y el cron
     *     usa CRON_SECRET. Ninguno depende de que el proxy refresque la cookie.
     *   - sentry-tunnel, sw.js, workbox-*.js, theme-init.js, manifest.json,
     *     las imagenes (public/icons/ incluida) y los estaticos de _next.
     *   - offline.html (regla "pages" en next.config.ts), y aqui no es solo
     *     ahorro: requiereSesion() la trata como ruta privada, a un invitado se
     *     le redirige a /login, y el service worker la precachea siguiendo el
     *     redirect. Guardaria la pagina de login como pagina sin red. Cualquier
     *     archivo nuevo que pida el SW (un importScripts, sobre todo, que NO
     *     sigue redirects y tumba el SW entero) tiene que ir en esta lista.
     *   - robots.txt y sitemap.xml, exactos (app/robots.ts y app/sitemap.ts).
     *     Los piden los buscadores, sin cookies: por el proxy, requiereSesion()
     *     los mandaba a /login y el buscador leia una redireccion en lugar de
     *     las reglas. Lo que dicen sale de lib/seo/paginas-para-buscadores.ts.
     *   - .well-known/security.txt, exacto: dice a donde avisar de una falla de
     *     seguridad, y lo lee cualquiera sin cuenta (app/.well-known).
     *   - .well-known/assetlinks.json y .well-known/apple-app-site-association,
     *     exactos (con $, como offline.html). Son los dos archivos estaticos de
     *     public/.well-known y los piden los verificadores de Google y Apple,
     *     sin cookies. requiereSesion() ya los trata como tecnicos, pero con
     *     cookie el proxy correria la RPC de confirmacion legal, o daria 503 si
     *     Auth no contesta (lib/supabase/middleware.ts). El resto de
     *     /.well-known/ NO es estatico: cae en [categoria]/[slug] (que da 404,
     *     no es una categoria), asi que sigue aqui, para que updateSession
     *     refresque la sesion y sanee las cabeceras en las que confia
     *     (marketplace)/layout.tsx. Un archivo de asociacion nuevo se agrega a
     *     esta lista y a la prueba: scripts/test-matcher-proxy.mjs.
     *
     * CADA EXCLUSION VA ANCLADA: termina en "$" (un archivo) o en "/" (una
     * carpeta). Un prefijo suelto saca del proxy todo lo que empiece igual,
     * y con ello la exigencia de sesion de lo que no es un archivo. Los de
     * public/icons/ ya los cubre la regla de extensiones; el tunel de Sentry
     * es exactamente /sentry-tunnel (la reescritura del SDK es
     * `/sentry-tunnel(/?)`); los .map de sw.js y de workbox se sirven tal
     * cual, como antes. Lo vigila lib/navigation/ruta-de-ficha.test.ts, que
     * compila este matcher con el codigo de Next.
     */
    "/((?!\\.well-known/(?:assetlinks\\.json|apple-app-site-association|security\\.txt)$|api(?:/|$)|sentry-tunnel/?$|sw\\.js(?:\\.map)?$|workbox-[^/]*\\.js(?:\\.map)?$|theme-init\\.js$|manifest\\.json$|offline\\.html$|robots\\.txt$|sitemap\\.xml$|_next/static/|_next/image(?:/|$)|favicon\\.ico$|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|webmanifest)$).*)",
    /*
     * Lo que hace falta para las dos reglas de conectar.vicinomarket.com
     * (lib/redes/dominio-del-viaje.ts). El resto de /api sigue fuera del proxy:
     * aqui solo entran sus propias direcciones y lo que dice venir de otro
     * subdominio.
     *
     * Next compara cada valor completo y como expresion regular. Los dominios van
     * sin escapar, para que digan lo mismo leidos como texto.
     */
    "/api/redes/:path*",
    { source: "/api/:path*", has: [{ type: "header", key: "sec-fetch-site", value: "same-site" }] },
    { source: "/api/:path*", has: [{ type: "header", key: "origin", value: "https?://.+\\.vicinomarket\\.com" }] },
    { source: "/api/:path*", has: [{ type: "header", key: "origin", value: "https?://.+\\.localhost(?::\\d+)?" }] },
    // En su dominio pasa todo por aqui, tambien los archivos: lo que no es suyo da 404.
    { source: "/:path*", has: [{ type: "host", value: "conectar.vicinomarket.com" }] },
    { source: "/:path*", has: [{ type: "host", value: "conectar.localhost" }] },
  ],
};
