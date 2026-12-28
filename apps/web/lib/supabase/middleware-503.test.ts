/**
 * Cuando la base no contesta, el proxy responde por su cuenta, sin la app
 * alrededor: era una hoja blanca con una frase y, en el telefono, sin ningun
 * boton para salir de ahi. Se vigila que las tres respuestas sean una pagina
 * que dice que fallo y deja reintentar en la misma direccion, y que comprobar
 * los documentos de la cuenta no deje esperando sin fin.
 *
 * El cliente es supabase-js de verdad con el `fetch` que arma el middleware: el
 * limite de espera vive ahi, y un doble de .rpc() no lo veria.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { cargarReal } from "../pruebas/cargar-real";

const SITIO = "https://sintetico.invalid";
const USUARIO = { id: "00000000-0000-4000-8000-000000000001", app_metadata: {}, user_metadata: {} };
const CONFIRMADA = {
  confirmed: true,
  documents: [
    { documento: "terminos", version: "1.1", confirmada: true },
    { documento: "aviso", version: "2.3", confirmada: true },
  ],
};

interface Escena {
  sesion?: "bien" | "falla";
  legal?: "bien" | "falla" | "cuelga";
  vendedor?: "bien" | "falla";
  /** Se llama cuando la lectura que no va a contestar ya salio. */
  alColgarse?: () => void;
}

/** El middleware de verdad, con una red que contesta, falla o no contesta nunca. */
async function cargar({ sesion = "bien", legal = "bien", vendedor = "bien", alColgarse }: Escena) {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase-falso.invalid";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-de-prueba";
  const contesta: Record<string, [string, unknown]> = {
    "/rest/v1/rpc/estado_confirmacion_legal": [legal, CONFIRMADA],
    "/rest/v1/rpc/mi_perfil": [vendedor, { es_vendedor: true, has_seen_onboarding: true }],
  };
  const red = async (entrada: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const [estado, cuerpo] = contesta[new URL(String(entrada)).pathname]!;
    if (estado === "bien") return Response.json(cuerpo);
    if (estado === "falla") return Response.json({ code: "57014", message: "sin conexion con la base" }, { status: 500 });
    return new Promise((_, cortar) => {
      init?.signal?.addEventListener("abort", () => cortar(init.signal!.reason), { once: true });
      alColgarse?.();
    });
  };
  const { updateSession } = await cargarReal<{ updateSession: (peticion: NextRequest) => Promise<Response> }>("lib/supabase/middleware.ts", {
    stubs: {
      "@supabase/ssr": {
        createServerClient: (url: string, llave: string, opciones: {
          global: { fetch: typeof fetch };
          cookies: { setAll: (cookies: Array<{ name: string; value: string; options: object }>) => void };
        }) => {
          opciones.cookies.setAll([{ name: "sb-refreshed", value: "token-renovado", options: { path: "/" } }]);
          const cliente = createClient(url, llave, { global: opciones.global, auth: { persistSession: false, autoRefreshToken: false } });
          return {
            rpc: cliente.rpc.bind(cliente),
            auth: {
              getUser: async () => sesion === "bien"
                ? { data: { user: USUARIO }, error: null }
                : { data: { user: null }, error: Object.assign(new Error("fetch failed"), { name: "AuthRetryableFetchError", status: 0 }) },
            },
          };
        },
      },
      "../actividad/marcar-visto": { marcarVistoHoy: () => {} },
    },
    globales: { fetch: red },
  });
  return (ruta: string) => updateSession(new NextRequest(SITIO + ruta));
}

const pedir = async (ruta: string, escena: Escena = {}) => (await cargar(escena))(ruta);

/** A donde lleva «Reintentar», como lo lee el navegador. */
function reintentar(html: string): string | undefined {
  const letras: Record<string, string> = { "&amp;": "&", "&quot;": '"', "&#39;": "'", "&lt;": "<", "&gt;": ">" };
  const href = /<a [^>]*href="([^"]*)"[^>]*>Reintentar<\/a>/.exec(html)?.[1];
  return href?.replace(/&(?:amp|quot|#39|lt|gt);/g, (entidad) => letras[entidad]!);
}

for (const [que, ruta, escena, titulo] of [
  ["la sesión", "/buscar?q=mesa&orden=precio", { sesion: "falla" }, "No pudimos comprobar tu sesión"],
  ["la cuenta", "/explorar", { legal: "falla" }, "No pudimos comprobar tu cuenta"],
  ["el perfil de vendedor", "/vender?from=/perfil", { vendedor: "falla" }, "No pudimos comprobar tu perfil de vendedor"],
] as Array<[string, string, Escena, string]>) {
  test(`sin poder comprobar ${que}: 503 con una página que dice qué falló y deja reintentar`, async () => {
    const respuesta = await pedir(ruta, escena);
    assert.equal(respuesta.status, 503);
    assert.equal(respuesta.headers.get("location"), null);
    assert.equal(respuesta.headers.get("cache-control"), "no-store");
    assert.equal(respuesta.headers.get("retry-after"), "5");
    assert.match(respuesta.headers.get("set-cookie") ?? "", /sb-refreshed=token-renovado/);
    assert.equal(respuesta.headers.get("content-type"), "text/html; charset=utf-8");

    const html = await respuesta.text();
    assert.match(html, /<html lang="es">/);
    assert.match(html, /<meta name="viewport" content="width=device-width,initial-scale=1/);
    assert.equal(/<title>([^<]*)<\/title>/.exec(html)?.[1], `${titulo} — VICINO`);
    assert.equal(/<h1>([^<]*)<\/h1>/.exec(html)?.[1], titulo);
    assert.match(html, /Espera unos segundos/);
    assert.match(html, /prefers-color-scheme:\s*dark/);
    assert.equal(reintentar(html), ruta);
    // La CSP del sitio deja los estilos en linea; ni scripts ni nada de fuera.
    assert.doesNotMatch(html, /<(?:script|link|img|iframe|form)\b|\son\w+=|javascript:|url\(|@import/i);
  });
}

test("una barra invertida en la búsqueda no hace perder la dirección", async () => {
  const html = await (await pedir("/buscar?q=a\\b", { sesion: "falla" })).text();
  assert.equal(reintentar(html), "/buscar?q=a%5Cb");
});

test("la dirección de «Reintentar» va escapada y no sale del sitio", async () => {
  const rara = `/comida/pan-d'elote&co?q="><script>alert(1)</script>&cat='x'`;
  const html = await (await pedir(rara, { sesion: "falla" })).text();
  const { pathname, search } = new URL(SITIO + rara);
  assert.equal(reintentar(html), pathname + search);
  assert.ok(html.includes("pan-d&#39;elote&amp;co?") && html.includes("&amp;cat="), "la direccion entro sin escapar");
  assert.doesNotMatch(html, /<script/i);

  // Una ruta que empieza por // el navegador la lee como otro sitio.
  assert.equal(reintentar(await (await pedir("//otro.invalid/entrar", { sesion: "falla" })).text()), "/");
});

test("si la base no contesta, comprobar los documentos se corta a los 5 segundos", async (t) => {
  const vueltas = async () => { for (let i = 0; i < 5; i += 1) await new Promise((lista) => setImmediate(lista)); };
  const respuestas: Response[] = [];
  let salio = () => {};
  const colgada = new Promise<void>((lista) => { salio = lista; });
  const abrir = await cargar({ legal: "cuelga", alColgarse: () => salio() });
  // setInterval tambien: el vigilante de suspension dejaria viva la prueba si el corte no llegara.
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: Date.now() });
  void abrir("/explorar").then((respuesta) => { respuestas.push(respuesta); });
  await colgada;

  t.mock.timers.tick(4_999);
  await vueltas();
  assert.equal(respuestas.length, 0, "se corto antes de tiempo");
  t.mock.timers.tick(1);
  await vueltas();
  assert.equal(respuestas[0]?.status, 503, "a los 5 segundos la persona sigue esperando");
  assert.equal(reintentar(await respuestas[0]!.text()), "/explorar");
});

test("con todo comprobado se pasa, también al llegar del alta a Vender", async () => {
  for (const ruta of ["/explorar", "/vender?bienvenida=1"]) {
    const respuesta = await pedir(ruta);
    assert.equal(respuesta.status, 200, ruta);
    assert.equal(respuesta.headers.get("location"), null, ruta);
  }
});
