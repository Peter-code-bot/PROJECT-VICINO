/**
 * El día en que empieza a valer un texto legal: la puerta que mira cada página con sesión,
 * la pantalla donde se confirma y el marco de la app. Con la web que ya trae el texto nuevo
 * y con la que todavía no. La hora exacta la prueba scripts/test-textos-legales-sql.ts.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buscarElementos, buscarPorProp, cargarReal, sentryEspia } from "../pruebas/cargar-real";
import { crearSupabaseFalso } from "../pruebas/supabase-falso";
import { cambioAnunciado, conTextosLegales, estadoLegal } from "../pruebas/textos-legales";
import { fetchConLimite } from "../supabase/fetch-con-limite";

const ANA = "00000000-0000-4000-8000-00000000000a";
const WEB_NUEVA = { terminos: ["7.1", "7.2"], aviso: ["8.4"] };
const WEB_VIEJA = { terminos: ["7.1"], aviso: ["8.4"] };
/** Empezó a valer la 7.2 y esta persona solo ha confirmado la 7.1. */
const CAMBIARON_LOS_TERMINOS = estadoLegal("7.2", "8.4", ["terminos"]);

class Redireccion extends Error {
  constructor(readonly destino: string) {
    super(`redirect ${destino}`);
  }
}

/** Entra a una página con sesión: 200 si pasa, o adónde la desvían. */
async function entrar(web: typeof WEB_NUEVA, estado: object) {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase-falso.invalid";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-de-prueba";
  const sentry = sentryEspia();
  const { updateSession } = await cargarReal<{ updateSession: (peticion: NextRequest) => Promise<Response> }>("lib/supabase/middleware.ts", {
    stubs: {
      ...conTextosLegales(web),
      "@sentry/nextjs": sentry,
      "@supabase/ssr": {
        createServerClient: () => ({
          auth: { getUser: async () => ({ data: { user: { id: ANA, is_anonymous: false, app_metadata: {}, user_metadata: {} } }, error: null }) },
          rpc: async () => ({ data: estado, error: null }),
        }),
      },
      "../actividad/marcar-visto": { marcarVistoHoy: () => {} },
    },
  });
  const abrir = async (ruta = "/buscar?q=mesa") => {
    const respuesta = await updateSession(new NextRequest(`https://vicino.example${ruta}`));
    return respuesta.headers.get("location") ?? respuesta.status;
  };
  return { abrir, sentry };
}

test("con la web nueva, la puerta pide confirmar el texto nuevo y luego deja pasar", async () => {
  assert.equal(await (await entrar(WEB_NUEVA, estadoLegal("7.1", "8.4"))).abrir(), 200, "antes del cambio");
  assert.equal(await (await entrar(WEB_NUEVA, CAMBIARON_LOS_TERMINOS)).abrir(), "https://vicino.example/confirmar-cuenta?next=%2Fbuscar%3Fq%3Dmesa");
  assert.equal(await (await entrar(WEB_NUEVA, estadoLegal("7.2", "8.4"))).abrir(), 200, "ya confirmado");
});

test("con la web vieja nadie se queda detenido, y el aviso al equipo sale una vez", async () => {
  const { abrir, sentry } = await entrar(WEB_VIEJA, CAMBIARON_LOS_TERMINOS);
  for (let pagina = 0; pagina < 3; pagina++) assert.equal(await abrir(), 200);
  assert.equal(sentry.captureMessage.llamadas.length, 1);
});

/** El marco del alta: adónde desvía, o null si deja entrar. Con `estado` null, la base no contesta. */
async function alta(web: typeof WEB_NUEVA, estado: object | null, yaUsabaSuCuenta = false, ruta = "/bienvenida") {
  const { cliente } = crearSupabaseFalso({
    usuario: { id: ANA },
    rpc: {
      estado_confirmacion_legal: () => (estado === null ? { status: 500, body: { message: "se cortó" } } : { status: 200, body: estado }),
      mi_perfil: () => ({ status: 200, body: [{ has_seen_onboarding: yaUsabaSuCuenta }] }),
    },
  });
  const { default: Marco } = await cargarReal<{ default: (p: { children: null }) => Promise<unknown> }>("app/(onboarding)/layout.tsx", {
    stubs: {
      ...conTextosLegales(web),
      "@/lib/supabase/server": { createClient: async () => cliente },
      "next/headers": { headers: async () => new Headers({ "x-vicino-ruta": ruta }) },
      "next/navigation": { redirect: (destino: string) => { throw new Redireccion(destino); } },
      "@/components/onboarding/onboarding-shell": { OnboardingViewport: () => null },
    },
  });
  try {
    await Marco({ children: null });
    return null;
  } catch (error) {
    if (!(error instanceof Redireccion)) throw error;
    return error.destino;
  }
}

/** Abre /confirmar-cuenta. Las casillas que pinta, o adónde manda. */
async function confirmar(web: typeof WEB_NUEVA, estado: object, yaUsabaSuCuenta = true) {
  const Casillas = () => null;
  const { cliente, peticiones } = crearSupabaseFalso({
    usuario: { id: ANA },
    tablas: { profiles: [{ id: ANA }] },
    rpc: {
      estado_confirmacion_legal: () => ({ status: 200, body: estado }),
      mi_perfil: () => ({ status: 200, body: [{ has_seen_onboarding: yaUsabaSuCuenta }] }),
    },
  });
  const pagina = await cargarReal<typeof import("../../app/(auth)/confirmar-cuenta/page")>("app/(auth)/confirmar-cuenta/page.tsx", {
    stubs: {
      ...conTextosLegales(web),
      "@sentry/nextjs": sentryEspia(),
      "@/lib/supabase/server": { createClient: async () => cliente },
      "next/navigation": { redirect: (destino: string) => { throw new Redireccion(destino); } },
      "./confirmacion-cuenta": { ConfirmacionCuenta: Casillas },
      "./cerrar-sesion": { CerrarSesion: () => null },
    },
  });
  try {
    const arbol = await pagina.default({ searchParams: Promise.resolve({ next: "/vender" }) });
    return {
      casillas: buscarElementos(arbol, Casillas).map(({ props }) => [props?.terminosVersion, props?.avisoVersion]),
      avisos: buscarPorProp(arbol, "role", "alert").length,
      peticiones,
    };
  } catch (error) {
    if (!(error instanceof Redireccion)) throw error;
    return { destino: error.destino, peticiones };
  }
}

test("se confirman las versiones que valen según la base, aunque cambien en fechas distintas", async () => {
  // Los Términos ya cambiaron y el Aviso todavía no.
  assert.deepEqual((await confirmar(WEB_NUEVA, CAMBIARON_LOS_TERMINOS)).casillas, [["7.2", "8.4"]]);
  // Después cambia el Aviso: se pide con los Términos que esa persona ya había confirmado.
  const conLosDos = { terminos: ["7.1", "7.2"], aviso: ["8.4", "8.5"] };
  assert.deepEqual((await confirmar(conLosDos, estadoLegal("7.2", "8.5", ["aviso"]))).casillas, [["7.2", "8.5"]]);
});

test("con la web vieja, quien ya usaba su cuenta sigue a donde iba y no se guarda nada", async () => {
  const { destino, peticiones } = await confirmar(WEB_VIEJA, CAMBIARON_LOS_TERMINOS);
  assert.equal(destino, "/vender");
  assert.deepEqual(peticiones.filter(({ recurso }) => recurso.includes("confirmar_documentos")), []);
});

test("con la web vieja, una cuenta nueva acaba donde se le explica que no se pudo comprobar, y nunca ve unas casillas con otro texto", async () => {
  const sinConfirmar = estadoLegal("7.2", "8.4", ["terminos", "aviso"]);
  assert.equal(await (await entrar(WEB_VIEJA, sinConfirmar)).abrir("/bienvenida"), 200, "la puerta no detiene a nadie");
  // El alta sí: ninguno de sus pasos se guardaría.
  assert.equal(await alta(WEB_VIEJA, sinConfirmar), "/confirmar-cuenta?next=%2Fbienvenida");
  const { destino, casillas, avisos } = await confirmar(WEB_VIEJA, sinConfirmar, false);
  assert.deepEqual([destino, casillas, avisos], [undefined, [], 1]);
});

test("al alta entra quien ya confirmó, quien ya usaba su cuenta y cualquiera si la base no contesta", async () => {
  assert.equal(await alta(WEB_NUEVA, estadoLegal("7.2", "8.4")), null);
  assert.equal(await alta(WEB_VIEJA, null), null);
  // Quien ya usaba su cuenta y va a empezar a vender: /confirmar-cuenta la devuelve aquí, y daría vueltas.
  const { destino } = await confirmar(WEB_VIEJA, CAMBIARON_LOS_TERMINOS);
  assert.equal(destino, "/vender");
  assert.equal(await alta(WEB_VIEJA, CAMBIARON_LOS_TERMINOS, true, "/empezar-a-vender"), null);
});

test("las casillas enlazan el texto exacto que se acepta, y lo abren aparte", async () => {
  const EnlaceExterno = ({ href }: { href: string }) => createElement("a", { "data-aparte": href });
  const { ConfirmacionCuenta } = await cargarReal<{ ConfirmacionCuenta: ComponentType<Record<string, unknown>> }>("app/(auth)/confirmar-cuenta/confirmacion-cuenta.tsx", {
    stubs: {
      "next/navigation": { useRouter: () => ({}) },
      "@/app/actions/legal": { confirmarDocumentosCuenta: async () => ({}) },
      "@/components/comunidades/enlace-externo": { EnlaceExterno },
    },
  });
  const html = renderToStaticMarkup(createElement(ConfirmacionCuenta, { userId: ANA, destino: "/", terminosVersion: "7.2", avisoVersion: "8.4" }));
  assert.deepEqual([...html.matchAll(/<a data-aparte="([^"]+)"/g)].map(([, href]) => href), ["/terminos?version=7.2", "/privacidad?version=8.4"]);
  assert.match(html, /Versión 7\.2.*Versión 8\.4/);
});

type Rpc = ReturnType<typeof crearSupabaseFalso>["cliente"]["rpc"];

/**
 * El marco de la app, o el de «Mi tienda»: qué cambios anuncia y si vigila que llegue el día con la pantalla abierta.
 * Con `quienAnuncia`, los anunciados se le preguntan a esa otra base.
 */
async function marco(anunciados: object[], usuario: { id: string } | null, web: typeof WEB_NUEVA, archivo = "app/(marketplace)/layout.tsx", quienAnuncia?: Rpc) {
  const CambioLegalEnPantalla = () => null;
  const BannerCambioLegal = () => null;
  const sentry = sentryEspia();
  const { cliente } = crearSupabaseFalso({
    usuario,
    tablas: { profiles: [{ nombre: "Ana", es_vendedor: true }] },
    rpc: {
      avisos_legales_pendientes: () => ({ status: 200, body: anunciados }),
      mi_perfil: () => ({ status: 200, body: [{ nombre: "Ana", has_seen_onboarding: true }] }),
      mis_chats_sin_leer: () => ({ status: 200, body: [{ chats: 0, mensajes: 0 }] }),
    },
  });
  const rpc = (funcion: string, datos?: object) =>
    (quienAnuncia && funcion === "avisos_legales_pendientes" ? quienAnuncia : cliente.rpc)(funcion, datos);
  const { default: Marco } = await cargarReal<{ default: (p: { children: null }) => Promise<unknown> }>(archivo, {
    stubs: {
      ...conTextosLegales(web),
      "@sentry/nextjs": sentry,
      "next/headers": { cookies: async () => ({ get: () => undefined }), headers: async () => new Headers({ "x-vicino-legal-confirmed": ANA }) },
      "@/lib/supabase/server": { createClient: async () => ({ ...cliente, rpc }) },
      "@/components/legal/banner-cambio-legal": { BannerCambioLegal },
      "@/components/legal/cambio-legal-en-pantalla": { CambioLegalEnPantalla },
    },
    aislarEntrada: {
      reales: ["react", "@/lib/navigation/rutas-legales", "@/lib/auth/confirmacion-legal", "@/lib/chat/nucleos/no-leidos", "@/lib/legal/avisos-para-visitas", "@/lib/legal/textos-que-faltan"],
    },
  });
  const arbol = await Marco({ children: null });
  // Dentro de algo que se anima quedaría por debajo de una ventana abierta: ese no cuenta.
  const tapados = buscarElementos(arbol, "div")
    .filter(({ props }) => String(props?.className).includes("animate-"))
    .flatMap((caja) => buscarElementos(caja, CambioLegalEnPantalla));
  return {
    anuncia: buscarElementos(arbol, BannerCambioLegal).map(({ props }) => (props?.avisos as unknown[]).length),
    vigila: buscarElementos(arbol, CambioLegalEnPantalla)
      .filter((uno) => !tapados.includes(uno))
      .map(({ props }) => [props?.userId, (props?.avisos as unknown[]).length]),
    reportes: sentry.captureMessage.llamadas.map(([mensaje, contexto]) => [mensaje.match(/\((.+)\)/)?.[1], contexto?.level]),
  };
}

test("el marco vigila el día solo si hay algo anunciado y hay sesión", async () => {
  const anunciado = [cambioAnunciado("terminos", "7.2", "2030-01-26T06:00:00+00:00")];
  assert.deepEqual(await marco([], { id: ANA }, WEB_NUEVA), { anuncia: [0], vigila: [], reportes: [] });
  assert.deepEqual(await marco(anunciado, { id: ANA }, WEB_NUEVA), { anuncia: [1], vigila: [[ANA, 1]], reportes: [] });
  assert.deepEqual(await marco(anunciado, null, WEB_NUEVA), { anuncia: [1], vigila: [], reportes: [] });
});

test("«Mi tienda» tiene su propio marco, y también lo vigila", async () => {
  const anunciado = [cambioAnunciado("terminos", "7.2", "2030-01-26T06:00:00+00:00")];
  assert.deepEqual((await marco(anunciado, { id: ANA }, WEB_NUEVA, "app/seller/layout.tsx")).vigila, [[ANA, 1]]);
  assert.deepEqual((await marco([], { id: ANA }, WEB_NUEVA, "app/seller/layout.tsx")).vigila, []);
});

test("si se anuncia un texto que la web no trae, el equipo se entera desde ese día y no el del cambio", async () => {
  const anunciado = [cambioAnunciado("terminos", "7.2", "2030-01-26T06:00:00+00:00")];
  assert.deepEqual((await marco(anunciado, null, WEB_VIEJA)).reportes, [["anunciado", "warning"]]);
});

test("si la base no contesta qué cambio viene, los dos marcos salen sin él a los 3 segundos", { timeout: 10_000 }, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const origen = "https://sin-respuesta.invalid";
  for (const archivo of ["app/(marketplace)/layout.tsx", "app/seller/layout.tsx"]) {
    let avisar = () => {};
    const preguntada = new Promise<void>((listo) => { avisar = listo; });
    // No contesta nunca: solo la suelta el límite de la app.
    const colgada: typeof fetch = (_url, init) => new Promise((_contesta, falla) => {
      init?.signal?.addEventListener("abort", () => falla(init.signal?.reason), { once: true });
      avisar();
    });
    const muda = createClient(origen, "llave-sintetica", { accessToken: async () => "token-sintetico", global: { fetch: fetchConLimite(colgada, origen) } });
    const pintando = marco([], { id: ANA }, WEB_NUEVA, archivo, muda.rpc.bind(muda));
    await preguntada;
    t.mock.timers.tick(3_000);
    assert.deepEqual((await pintando).vigila, [], archivo);
  }
});
