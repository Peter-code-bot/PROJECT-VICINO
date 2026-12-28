/**
 * Limite por IP de la pagina de un enlace de invitacion
 * (/comunidades/unirse/<token>) en proxy.ts.
 *
 * Se vigilan tres piezas: paginaConLimite (lib/pagina-con-limite.ts), que
 * decide que rutas cuentan y en que cubo; el proxy REAL, cargado con
 * cargarReal y con la sesion y el freno de Upstash sustituidos, que da a cada
 * cubo su limitador; y unirseRateLimit y paginaRateLimit (lib/rate-limit.ts),
 * que se construyen sin analitica y que sin credenciales no frenan, como los
 * demas. Vive en lib/comunidades para que la corra el paso de CI de comunidades.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest, NextResponse } from "next/server";
import { cargarReal } from "../pruebas/cargar-real";
import { getClientIp } from "../rate-limit";
import { paginaConLimite } from "../pagina-con-limite";
import { paginaDeAviso } from "../pagina-de-aviso";

type RateLimit = typeof import("../rate-limit");

// Sintetico y de baja entropia, para que el escaneo de secretos no lo confunda con una llave.
const TOKEN = "ab".repeat(32);
const INVITACION = `/comunidades/unirse/${TOKEN}`;
const ID = "00000000-0000-4000-8000-000000000001";
// Rango de documentacion (RFC 5737): no es la IP de nadie.
const IP = "203.0.113.7";

test("paginaConLimite: la invitacion cuenta en su propio cubo, tambien en sus formas RSC", () => {
  for (const ruta of [
    INVITACION,
    `${INVITACION}.rsc`,
    `${INVITACION}.segments/_tree.segment`,
    `${INVITACION}.segments/_tree.segment.rsc`,
    `${INVITACION}.segments/comunidades/unirse/$d$token/__PAGE__.segment`,
    `${INVITACION}/`,
    `/comunidades/unirse/${TOKEN.toUpperCase()}`,
    `//comunidades//unirse//${TOKEN}`,
    // Una letra codificada es la misma letra.
    `/comunidades/unirs%65/${TOKEN}`,
    // Un tramo que no es un token tambien carga la pagina.
    "/comunidades/unirse/otra-cosa",
  ]) {
    assert.equal(paginaConLimite(ruta), "unirse", ruta);
  }
});

test("paginaConLimite: el home, /buscar y /comunidades van en el cubo pagina", () => {
  assert.equal(paginaConLimite("/"), "pagina");
  assert.equal(paginaConLimite("/buscar"), "pagina");
  assert.equal(paginaConLimite("/comunidades"), "pagina");
  // Una letra codificada es la misma letra.
  assert.equal(paginaConLimite("/comunidade%73"), "pagina");
});

test("paginaConLimite: la de una solicitud de borrado va en el cubo pagina, tambien en sus formas RSC", () => {
  const solicitud = `/borrado-de-datos/${"0a".repeat(16)}`;
  for (const ruta of [solicitud, `${solicitud}/`, `${solicitud}.rsc`, `${solicitud}.segments/_tree.segment`, `//borrado-de-datos//${"0a".repeat(16)}`, "/borrado-de-dato%73/x"]) {
    assert.equal(paginaConLimite(ruta), "pagina", ruta);
  }
  for (const ruta of ["/borrado-de-datos", "/borrado-de-datos/", `${solicitud}/x`, `/x${solicitud}`, "/borrado-de-datosx/1"]) assert.equal(paginaConLimite(ruta), null, ruta);
});

test("paginaConLimite: las paginas legales no gastan el cupo del home", () => {
  // El pie de cada pagina y la pantalla de entrar las piden por adelantado: con
  // ellas dentro, abrir /login gastaria cuatro de las cargas de esa IP.
  for (const ruta of ["/terminos", "/privacidad", "/eliminar-cuenta"]) assert.equal(paginaConLimite(ruta), null, ruta);
});

test("paginaConLimite: lo que cuelga de /comunidades y las rutas parecidas no cuentan", () => {
  for (const ruta of [
    // Next la redirige a /comunidades antes de llamar al proxy.
    "/comunidades/",
    "/comunidades/unirse",
    "/comunidades/unirse/",
    "/comunidades/unirse//",
    "/comunidades/unirse.rsc",
    // El QR tiene su propio limite en su ruta.
    `${INVITACION}/qr`,
    `/comunidades/${ID}`,
    `/comunidades/${ID}.rsc`,
    `/comunidades/${ID}/eventos`,
    `/comunidades/${ID}/eventos/${ID}`,
    `/comunidades/${ID}/eventos/${ID}/calendario`,
    `/comunidades/${ID}/administrar`,
    `/comunidades/${ID}/publicacion/${ID}`,
    `/comunidades/unirse-ya/${TOKEN}`,
    `/micomunidades/unirse/${TOKEN}`,
    `/x/comunidades/unirse/${TOKEN}`,
    // Una barra codificada no separa segmentos: es otra ruta.
    `/comunidades%2Funirse%2F${TOKEN}`,
    "/admin/comunidades",
    "/buscar/x",
    "/login",
  ]) {
    assert.equal(paginaConLimite(ruta), null, ruta);
  }
});

test("paginaConLimite: una ruta enorme no la cuelga", () => {
  const inicio = Date.now();
  paginaConLimite(`/comunidades/unirse/${"a".repeat(200_000)}/x`);
  paginaConLimite(`${"/".repeat(200_000)}x`);
  paginaConLimite(`/comunidades/unirse/${".segments".repeat(20_000)}/`);
  paginaConLimite(`/comunidades/unirse/${"%61".repeat(60_000)}/x`);
  paginaConLimite(`/borrado-de-datos/${".segments".repeat(20_000)}/x`);
  assert.ok(Date.now() - inicio < 2_000, "paginaConLimite tardo demasiado");
});

interface ModuloProxy {
  proxy(request: NextRequest): Promise<Response>;
}

/** Lo que devuelve updateSession: la peticion siguio su camino. */
const SESION = NextResponse.next();
const LIMITE_DE_PAGINA = { limitador: "paginaRateLimit" };
const LIMITE_DE_INVITACION = { limitador: "unirseRateLimit" };

/** El proxy real con la sesion sustituida y un freno que responde `exito`. */
async function cargarProxy(exito: boolean) {
  const claves: Array<[unknown, string]> = [];
  const sesiones: string[] = [];
  const { proxy } = await cargarReal<ModuloProxy>("proxy.ts", {
    stubs: {
      "@/lib/supabase/middleware": {
        updateSession: async (request: NextRequest) => {
          sesiones.push(request.nextUrl.pathname);
          return SESION;
        },
      },
      "@/lib/rate-limit": {
        getClientIp,
        oauthCallbackRateLimit: { limitador: "oauthCallbackRateLimit" },
        paginaRateLimit: LIMITE_DE_PAGINA,
        unirseRateLimit: LIMITE_DE_INVITACION,
        check: async (limitador: unknown, clave: string) => {
          claves.push([limitador, clave]);
          return { success: exito };
        },
      },
    },
  });
  return { proxy, claves, sesiones };
}

function peticion(ruta: string): NextRequest {
  return new NextRequest(`https://sintetico.invalid${ruta}`, { headers: { "x-forwarded-for": `${IP}, 10.0.0.1` } });
}

test("proxy: la invitacion se cuenta por IP con su propio limitador, y la clave no lleva el token", async () => {
  const { proxy, claves, sesiones } = await cargarProxy(true);
  for (const ruta of [INVITACION, `${INVITACION}.segments/_tree.segment`]) {
    assert.equal(await proxy(peticion(ruta)), SESION, ruta);
  }
  assert.deepEqual(claves, [
    [LIMITE_DE_INVITACION, `unirse:${IP}`],
    [LIMITE_DE_INVITACION, `unirse:${IP}`],
  ]);
  assert.equal(sesiones.length, 2);
});

test("proxy: el home, /buscar y /comunidades van con paginaRateLimit en su cubo, y lo que cuelga de /comunidades no se cuenta", async () => {
  const { proxy, claves, sesiones } = await cargarProxy(true);
  for (const ruta of ["/", "/buscar", "/comunidades", `/comunidades/${ID}`, `${INVITACION}/qr`, "/comunidades/unirse"]) {
    assert.equal(await proxy(peticion(ruta)), SESION, ruta);
  }
  assert.deepEqual(claves, [
    [LIMITE_DE_PAGINA, `pagina:${IP}`],
    [LIMITE_DE_PAGINA, `pagina:${IP}`],
    [LIMITE_DE_PAGINA, `pagina:${IP}`],
  ]);
  assert.equal(sesiones.length, 6);
});

test("proxy: con el cupo agotado la invitacion recibe el 429 de las paginas y no llega a la sesion", async () => {
  const { proxy, claves, sesiones } = await cargarProxy(false);
  const respuesta = await proxy(peticion(INVITACION));
  assert.equal(respuesta.status, 429);
  assert.equal(respuesta.headers.get("retry-after"), "60");
  assert.equal(respuesta.headers.get("cache-control"), "private, no-store");
  assert.match(respuesta.headers.get("content-type") ?? "", /^text\/html/);
  assert.ok(!(await respuesta.text()).toLowerCase().includes(TOKEN));
  assert.deepEqual(claves, [[LIMITE_DE_INVITACION, `unirse:${IP}`]]);
  assert.equal(sesiones.length, 0);
});

test("proxy: en el home, /buscar y /comunidades el 429 es la misma pagina que el 503 y deja reintentar ahi mismo", async () => {
  const { proxy, sesiones } = await cargarProxy(false);
  for (const ruta of ["/", "/buscar?q=mesa&orden=precio", "/comunidades"]) {
    const respuesta = await proxy(peticion(ruta));
    assert.equal(respuesta.status, 429, ruta);
    assert.equal(respuesta.headers.get("retry-after"), "60", ruta);
    assert.equal(respuesta.headers.get("cache-control"), "private, no-store", ruta);
    assert.equal(await respuesta.text(), paginaDeAviso({
      titulo: "Demasiadas solicitudes",
      texto: "Hemos recibido muchas peticiones desde tu conexión. Espera un minuto y vuelve a intentarlo.",
      reintentar: ruta,
    }), ruta);
  }
  assert.equal(sesiones.length, 0);
});

/** Corre `cuerpo` sin las credenciales de Upstash ni VERCEL_ENV, y despues las deja como estaban. */
async function sinUpstash(cuerpo: () => Promise<void>): Promise<void> {
  const nombres = ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "VERCEL_ENV"] as const;
  const antes = nombres.map((nombre) => [nombre, process.env[nombre]] as const);
  for (const nombre of nombres) delete process.env[nombre];
  try {
    await cuerpo();
  } finally {
    for (const [nombre, valor] of antes) {
      if (valor === undefined) delete process.env[nombre];
      else process.env[nombre] = valor;
    }
  }
}

test("proxy: sin las variables de Upstash el limite deja pasar todo, como hasta ahora", async () => {
  await sinUpstash(async () => {
    const sesiones: string[] = [];
    // El freno real de lib/rate-limit.ts: sin credenciales, check() no frena.
    const { proxy } = await cargarReal<ModuloProxy>("proxy.ts", {
      stubs: {
        "@/lib/supabase/middleware": {
          updateSession: async (request: NextRequest) => {
            sesiones.push(request.nextUrl.pathname);
            return SESION;
          },
        },
      },
    });
    for (let vuelta = 0; vuelta < 100; vuelta++) {
      assert.equal(await proxy(peticion(INVITACION)), SESION);
    }
    assert.equal(sesiones.length, 100);
  });
});

/** Doble de Ratelimit: guarda las opciones con que se construye cada limitador. */
class RatelimitDoble {
  readonly opciones: Record<string, unknown>;
  constructor(opciones: Record<string, unknown>) {
    this.opciones = opciones;
  }
  static slidingWindow(tope: number, ventana: string) {
    return { tope, ventana };
  }
  static tokenBucket(_cadaVez: number, ventana: string, tope: number) {
    return { tope, ventana };
  }
}

test("en la invitacion y al navegar caben 300 por minuto, y en lo demas que lee pesado 60; nada guarda que IP abrio que", async () => {
  // sinUpstash repone al final las variables que hubiera; aqui dentro son sinteticas.
  await sinUpstash(async () => {
    process.env.UPSTASH_REDIS_REST_URL = "https://sintetico.invalid";
    process.env.UPSTASH_REDIS_REST_TOKEN = "sintetico";
    const rl = await cargarReal<RateLimit>("lib/rate-limit.ts", {
      stubs: {
        "@upstash/ratelimit": { Ratelimit: RatelimitDoble },
        "@upstash/redis": { Redis: { fromEnv: () => ({}) } },
      },
    });
    for (const [nombre, prefijo, tope] of [
      ["unirseRateLimit", "rl:unirse", 300],
      ["paginaRateLimit", "rl:pagina", 300],
      ["readHeavyRateLimit", "rl:read", 60],
    ] as const) {
      const { opciones } = rl[nombre] as unknown as RatelimitDoble;
      assert.equal(opciones.analytics, false, nombre);
      assert.equal(opciones.prefix, prefijo);
      assert.deepEqual(opciones.limiter, { tope, ventana: "1 m" }, nombre);
    }
  });
});

test("unirseRateLimit: sin las variables de Upstash vale null y no frena, como los demas limitadores", async () => {
  await sinUpstash(async () => {
    const rl = await cargarReal<RateLimit>("lib/rate-limit.ts");
    assert.ok("unirseRateLimit" in rl, "lib/rate-limit.ts no exporta unirseRateLimit");
    assert.equal(rl.unirseRateLimit, null);
    assert.equal(rl.paginaRateLimit, null);
    assert.equal(rl.readHeavyRateLimit, null);
    assert.equal(rl.oauthCallbackRateLimit, null);
    // Una vuelta mas que su tope de 300 por minuto: sin credenciales no hay tope.
    for (let vuelta = 0; vuelta < 301; vuelta++) {
      assert.deepEqual(await rl.check(rl.unirseRateLimit, `unirse:${IP}`), { success: true });
    }
  });
});
