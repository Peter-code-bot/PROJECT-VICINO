import { createServerClient } from "@supabase/ssr";
import { fetchConLimite } from "./fetch-con-limite";
import type { Database } from "@/types/database.types";
import { NextResponse, type NextRequest } from "next/server";
import { destinoAutenticadoSeguro } from "../auth/destino-seguro";
import { usuarioOInvitado } from "../session-auth";
import { CABECERA_RUTA } from "../navigation/rutas-legales";
import { requiereSesion, loginPara, COOKIE_DESTINO_ONBOARDING } from "../auth/acceso-invitado";
import { exentaDeConfirmacionLegal, legalStateSchema, rutaConfirmacionCuenta } from "../auth/confirmacion-legal";
import { faltaElCodigo, rutaDelCodigo } from "../auth/segundo-factor-al-entrar";
import { COOKIE_AGREGANDO_CUENTA, expulsarDePantallaDeEntrada } from "../cuentas/agregando-cuenta";
import { marcarVistoHoy } from "../actividad/marcar-visto";

export async function updateSession(request: NextRequest, nonce?: string) {
  // Forward nonce to Server Components via request headers
  const forwardHeaders = new Headers(request.headers);
  forwardHeaders.delete("x-vicino-legal-confirmed");
  if (nonce) forwardHeaders.set("x-nonce", nonce);
  // La ruta real para los layouts, que no la reciben. SIEMPRE se sobrescribe:
  // un valor que mandara el cliente no llega nunca a los Server Components.
  forwardHeaders.set(CABECERA_RUTA, request.nextUrl.pathname + request.nextUrl.search);

  let supabaseResponse = NextResponse.next({
    request: { headers: forwardHeaders },
  });

  // El generic Database es lo que hace que tsc valide los nombres de columna
  // de cada .select(). Sin el, un select de una columna que no existe compila
  // y PostgREST devuelve { data: null, error }, que es como se perdieron cuatro
  // selects en silencio. Los tipos se regeneran con: node scripts/gen-types.mjs
  const supabase = createServerClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      global: { fetch: fetchConLimite(fetch, process.env.NEXT_PUBLIC_SUPABASE_URL!) },
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          forwardHeaders.set("cookie", request.cookies.toString());
          supabaseResponse = NextResponse.next({
            request: { headers: forwardHeaders },
          });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  // Refresh session — important for Server Components
  let user;
  try {
    user = await usuarioOInvitado(supabase);
  } catch {
    const unavailable = new NextResponse("No pudimos comprobar tu sesión. Intenta de nuevo.", {
      status: 503,
      headers: { "Cache-Control": "no-store", "Retry-After": "5" },
    });
    for (const cookie of supabaseResponse.cookies.getAll()) unavailable.cookies.set(cookie);
    return unavailable;
  }

  const pathname = request.nextUrl.pathname;
  const esRutaAdmin = pathname === "/admin" || pathname.startsWith("/admin/");
  const conCacheAdmin = (res: NextResponse): NextResponse => {
    if (esRutaAdmin) res.headers.set("Cache-Control", "private, no-store");
    return res;
  };

  // Un dia con sesion queda en actividad_diaria (privada); una vez por cuenta,
  // dispositivo y dia, despues de responder. Va antes de los redirects: todos
  // copian las cookies de supabaseResponse.
  if (user) marcarVistoHoy(supabase, request, supabaseResponse, user.id);

  if (user && !exentaDeConfirmacionLegal(pathname)) {
    const { data: legalData, error: legalError } = await supabase.rpc("estado_confirmacion_legal");
    if (legalError) {
      const unavailable = new NextResponse("No pudimos comprobar el estado legal de tu cuenta. Intenta de nuevo.", {
        status: 503,
        headers: { "Cache-Control": "no-store", "Retry-After": "5" },
      });
      for (const cookie of supabaseResponse.cookies.getAll()) unavailable.cookies.set(cookie);
      return unavailable;
    }
    const legal = legalStateSchema.safeParse(legalData);
    if (!legal.success || !legal.data.confirmed) {
      const destino = destinoAutenticadoSeguro(pathname + request.nextUrl.search);
      const response = NextResponse.redirect(new URL(rutaConfirmacionCuenta(destino), request.url));
      for (const cookie of supabaseResponse.cookies.getAll()) response.cookies.set(cookie);
      return conCacheAdmin(response);
    }
    // Trusted request-only signal. Always overwrite an incoming client header.
    forwardHeaders.set("x-vicino-legal-confirmed", user.id);
    const renewedCookies = supabaseResponse.cookies.getAll();
    supabaseResponse = NextResponse.next({ request: { headers: forwardHeaders } });
    for (const cookie of renewedCookies) supabaseResponse.cookies.set(cookie);
  } else {
    forwardHeaders.delete("x-vicino-legal-confirmed");
  }

  if (!user && requiereSesion(pathname + request.nextUrl.search)) {
    const response = NextResponse.redirect(new URL(loginPara(pathname + request.nextUrl.search), request.url));
    for (const cookie of supabaseResponse.cookies.getAll()) response.cookies.set(cookie);
    return conCacheAdmin(response);
  }
  if (user && pathname === "/bienvenida" && request.nextUrl.searchParams.has("next")) {
    const next = destinoAutenticadoSeguro(request.nextUrl.searchParams.get("next"));
    supabaseResponse.cookies.set(COOKIE_DESTINO_ONBOARDING, next, { httpOnly: true, sameSite: "lax", secure: request.nextUrl.protocol === "https:", path: "/", maxAge: 1800 });
  }

  // Redirect authenticated users away from auth pages.
  //
  // Se respeta el ?next= para volver a donde la persona iba, preservando destinos
  // legitimos (como /buscar?q=mesa o /vender) mediante destinoAutenticadoSeguro,
  // que descarta destinos que apunten de vuelta a /login, /register o /forgot-password
  // para evitar bucles de redireccion.
  //
  // Crucial: se copian las cookies renovadas por createServerClient al objeto
  // redirectResponse, para no perder la sesion recien emitida o refrescada.
  //
  // Excepcion: "agregar cuenta" (lib/cuentas/agregando-cuenta.ts). Con esa
  // cookie, puesta por la hoja de cuentas y de 10 minutos, quien YA tiene
  // sesion puede ver /login y /register para entrar con OTRA cuenta sin cerrar
  // la actual. Las paginas y la accion signUp leen la misma cookie.
  if (expulsarDePantallaDeEntrada(!!user, pathname, request.cookies.get(COOKIE_AGREGANDO_CUENTA)?.value)) {
    const next = request.nextUrl.searchParams.get("next");
    const destino = destinoAutenticadoSeguro(next);
    // Con segundo factor y sin su código, regresar aquí tampoco se lo salta. La
    // sesión ya está en las cookies, y solo se lee en cuentas que tienen factor.
    const { data: abierta } = user?.factors?.length ? await supabase.auth.getSession() : { data: null };
    const redirectUrl = new URL(faltaElCodigo(abierta) ? rutaDelCodigo(destino) : destino, request.url);
    const redirectResponse = NextResponse.redirect(redirectUrl);
    for (const cookie of supabaseResponse.cookies.getAll()) {
      redirectResponse.cookies.set(cookie);
    }
    return redirectResponse;
  }

  // Phase 9: gate /vender and /seller/* on `profiles.es_vendedor` for
  // authenticated users. Defense-in-depth — seller layout also redirects.
  //
  // Ahora manda a /empezar-a-vender, la ruta dedicada del alta. Antes mandaba a
  // /perfil/editar?prompt=seller-mode, y ese parametro NO LO LEIA NADIE: la
  // persona aterrizaba en la pantalla generica de editar perfil con la casilla
  // que tenia que marcar por debajo de seis campos. Era el item 7 del backlog.
  //
  // No hay bucle: /empezar-a-vender manda a /vender a quien YA es vendedor, y
  // aqui solo entra quien no lo es.
  if (
    user &&
    (pathname === "/vender" ||
      pathname.startsWith("/vender/") ||
      pathname === "/seller" ||
      pathname.startsWith("/seller/"))
  ) {
    const { data: gateProfile, error: gateError } = await supabase
      .from("profiles")
      .select("es_vendedor, has_seen_onboarding")
      .eq("id", user.id)
      .maybeSingle();
    if (gateError) {
      const unavailable = new NextResponse("No se pudo verificar el acceso. Intenta de nuevo.", {
        status: 503,
        headers: { "Cache-Control": "no-store", "Retry-After": "5" },
      });
      for (const cookie of supabaseResponse.cookies.getAll()) unavailable.cookies.set(cookie);
      return unavailable;
    }
    if (gateProfile?.has_seen_onboarding === false) {
      const url = request.nextUrl.clone();
      const destino = destinoAutenticadoSeguro(url.pathname + url.search);
      url.pathname = "/bienvenida";
      url.search = new URLSearchParams({ next: destino }).toString();
      const response = NextResponse.redirect(url);
      for (const cookie of supabaseResponse.cookies.getAll()) response.cookies.set(cookie);
      return response;
    }
    if (!gateProfile?.es_vendedor) {
      const url = request.nextUrl.clone();
      url.pathname = "/empezar-a-vender";
      url.search = "";
      const response = NextResponse.redirect(url);
      for (const cookie of supabaseResponse.cookies.getAll()) response.cookies.set(cookie);
      return response;
    }
  }

  return conCacheAdmin(supabaseResponse);
}
