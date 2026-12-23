/**
 * Arnes del viaje de «Mis redes»: el proxy, las rutas y las acciones de verdad sobre la base de PGlite, con un navegador y
 * un Meta fingidos.
 *
 * El navegador fingido guarda y manda cookies con las reglas de uno de verdad (Domain, Path, __Host-, Max-Age), dice de
 * donde viene cada peticion y sigue las redirecciones. Nada de esto paso por un navegador, un telefono ni Meta.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "../../apps/web/node_modules/next/server";
import { cargarReal, sentryEspia } from "../../apps/web/lib/pruebas/cargar-real";
import { correElProxy } from "../../apps/web/lib/pruebas/matcher-de-proxy";
import { entorno, llamar, nuevaLlave, type Base, type Cofre, type Cuenta, type ErrorDeLaBase, type Fila, type Papel, type Red } from "./pglite-redes";

export const VICINO = "https://vicinomarket.com";
export const CONECTAR = "https://conectar.vicinomarket.com";
const BANDERA = "NEXT_PUBLIC_VICINO_CONECTAR_REDES";
const DE_LA_APP = "Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/140 Mobile Safari/537.36 VICINO-Android";
const DE_LA_WEB = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1";

// --- El navegador ---

interface Cookie { nombre: string; valor: string; dominio: string; soloSuHost: boolean; ruta: string; caduca: number | null; httpOnly: boolean }

function leerSetCookie(linea: string, host: string): Cookie | null {
  const [par = "", ...resto] = linea.split(/;\s*/);
  const igual = par.indexOf("=");
  const atributos = new Map(resto.map((atributo) => {
    const [nombre = "", valor = ""] = atributo.split("=");
    return [nombre.toLowerCase(), valor] as const;
  }));
  const nombre = par.slice(0, igual);
  const dominio = atributos.get("domain")?.toLowerCase();
  if (dominio && dominio !== host && !host.endsWith(`.${dominio}`)) return null;
  if (nombre.startsWith("__Host-") && (dominio || atributos.get("path") !== "/" || !atributos.has("secure"))) return null;
  assert.equal(atributos.get("samesite"), "lax", `${nombre}: la vuelta de Meta llega desde otro sitio`);
  return {
    nombre, valor: par.slice(igual + 1), dominio: dominio ?? host, soloSuHost: !dominio, ruta: atributos.get("path") ?? "/",
    caduca: atributos.has("max-age") ? Date.now() + Number(atributos.get("max-age")) * 1000 : null, httpOnly: atributos.has("httponly"),
  };
}

export class Navegador {
  #cookies: Cookie[] = [];
  /** Lo que se pidio, sin el fragmento: el navegador no lo manda. */
  readonly pedidas: string[] = [];
  readonly agente: string;
  constructor(donde: "web" | "app" = "web") {
    this.agente = donde === "app" ? DE_LA_APP : DE_LA_WEB;
  }

  guardar(host: string, respuesta: Response): void {
    for (const linea of respuesta.headers.getSetCookie()) {
      const nueva = leerSetCookie(linea, host);
      assert.ok(nueva, `el navegador tiraria esta cookie: ${linea.split("=")[0]}`);
      this.#cookies = this.#cookies.filter((c) => c.nombre !== nueva.nombre || c.dominio !== nueva.dominio || c.ruta !== nueva.ruta);
      if (nueva.caduca === null || nueva.caduca > Date.now()) this.#cookies.push(nueva);
    }
  }
  /** Las que le tocan a esa direccion. */
  para(host: string, ruta: string): Cookie[] {
    return this.#cookies.filter((c) =>
      (c.soloSuHost ? host === c.dominio : host === c.dominio || host.endsWith(`.${c.dominio}`))
      && (ruta === c.ruta || ruta.startsWith(c.ruta.endsWith("/") ? c.ruta : `${c.ruta}/`)));
  }
  /** La sesion de VICINO, como la deja @supabase/ssr: solo de su dominio y legible por un guion. */
  entrar(persona: string): void {
    this.#cookies = [...this.#cookies.filter((c) => !c.nombre.startsWith("sb-")),
      { nombre: "sb-proyecto-auth-token", valor: persona, dominio: new URL(VICINO).host, soloSuHost: true, ruta: "/", caduca: null, httpOnly: false }];
  }
  /** Como si hubieran pasado los 15 minutos de una cookie. */
  olvidar(empieza: string): void {
    this.#cookies = this.#cookies.filter((c) => !c.nombre.startsWith(empieza));
  }
  get cookies(): readonly Cookie[] {
    return this.#cookies;
  }
}

// --- Meta ---

/** Que cuentas compartio la persona, o por que no se pudo. `truena`: la llave se guarda, y la respuesta se pierde. */
interface LoQuePaso { cuentas: Cuenta[] | string; truena: boolean }
const enMeta = new Map<string, LoQuePaso>();
/** El codigo que Meta da cuando la persona acepta. */
export function codigoDeMeta(cuentas: Cuenta[] | string, { truena = false } = {}): string {
  const codigo = `codigo-${randomUUID()}`;
  enMeta.set(codigo, { cuentas, truena });
  return codigo;
}

interface VueltaDeRed { intento: string; tienda: string; red: Red }

/** Lo que hara lib/redes/meta-login.ts cuando hable con Meta, con el cofre y la base de verdad. */
function metaFingido(db: Base, cofre: Cofre, pases: string[]) {
  return {
    direccionEnMeta: (red: Red, estado: string) => `https://www.facebook.com/dialog/oauth?config=${red}&state=${estado}`,
    canjearEnMeta: async ({ intento, tienda, red }: VueltaDeRed, codigo: string) => {
      const { cuentas, truena } = enMeta.get(codigo) ?? { cuentas: "codigo_vencido", truena: false };
      enMeta.delete(codigo);
      if (typeof cuentas === "string") return { motivo: cuentas };
      const [comprobante, fila, valor] = [cofre.generarPase(), randomUUID(), nuevaLlave()];
      pases.push(comprobante, valor);
      await llamar(db, "service_role", null, "guardar_llave_de_red", {
        p_intento_id: intento, p_llave_id: fila, p_permisos: ["mensajes"], p_opciones: JSON.stringify(cuentas), p_comprobante_hash: cofre.huellaDePase(comprobante),
        p_llave_cifrada: cofre.cifrarLlave(new cofre.Llave(valor), { fila, tienda, red }, entorno(1)),
      });
      // Asi se ve un fallo de red de verdad: con la direccion, y la llave dentro.
      if (truena) throw new TypeError(`fetch https://graph.facebook.com/me?access_token=${valor}`);
      return { comprobante, cuentas: cuentas.map(({ nombre }) => nombre ?? "") };
    },
  };
}

// --- El servidor ---

type Ruta = (peticion: NextRequest, contexto: { params: Promise<Record<string, string>> }) => Promise<Response>;
export interface Acciones {
  empezarConexion(red: unknown): Promise<{ irA: string } | { error: string }>;
  verConexion(comprobante: unknown): Promise<{ red: Red; cuentas: Array<{ id: string; nombre: string }> } | { error: string }>;
  confirmarConexion(comprobante: unknown, cuenta: unknown): Promise<{ conexion: { red: Red; estado: string; cuenta: string | null } } | { error: string }>;
}
const RUTAS = {
  "/api/redes/boleto": ["app/api/redes/boleto/route.ts", {}],
  "/api/redes/vuelta": ["app/api/redes/vuelta/route.ts", {}],
  "/api/redes/cancelar": ["app/api/redes/cancelar/route.ts", {}],
  "/conectar/listo": ["app/conectar/listo/route.ts", {}],
  "/conectar/instagram": ["app/conectar/[red]/route.ts", { red: "instagram" }],
  "/conectar/messenger": ["app/conectar/[red]/route.ts", { red: "messenger" }],
  "/conectar/whatsapp": ["app/conectar/[red]/route.ts", { red: "whatsapp" }],
} as const;

export interface OpcionesDelServidor {
  bandera?: string;
  /** Con el modulo de hoy, que todavia no habla con Meta. */
  sinMeta?: boolean;
  /** Las rutas solas, sin el proxy delante. */
  sinProxy?: boolean;
  /** El freno contesta que no. */
  frenado?: () => boolean;
  /** Antes de cada llamada a la base: si lanza, falla; si devuelve algo, eso es lo que contesta. */
  alLlamar?: (funcion: string) => unknown;
}

/** VICINO encendido, sobre esa base. */
export async function encender(db: Base, cofre: Cofre, { bandera = "1", sinMeta = false, sinProxy = false, frenado = () => false, alLlamar = () => {} }: OpcionesDelServidor = {}) {
  const sentry = sentryEspia();
  /** Todo lo que no puede salir en un aviso, en la consola ni en una direccion. */
  const pases: string[] = [];
  const argumentos: Fila[] = [];
  const peticiones: Array<{ host: string; ruta: string; cookies: string[] }> = [];
  /** La peticion que atiende una accion: de ahi salen la sesion, las cabeceras y las cookies. */
  let enCurso: { navegador: Navegador; cabeceras: Headers; puestas: Headers } | null = null;

  const rpc = (papel: Papel, persona: () => string | null) => async (funcion: string, args: Fila = {}) => {
    argumentos.push(args);
    try {
      const otraCosa = alLlamar(funcion);
      if (otraCosa !== undefined) return { data: otraCosa, error: null };
      return { data: await llamar<unknown>(db, papel, persona(), funcion, args), error: null };
    } catch (error) {
      const { code = "", message, detail: details = null, hint = null } = error as ErrorDeLaBase & { hint?: string };
      return { data: null, error: Object.assign(new Error(message), { name: "PostgrestError", code, details, hint }) };
    }
  };
  const sesion = () => enCurso?.navegador.para(new URL(VICINO).host, "/").find(({ nombre }) => nombre.startsWith("sb-"))?.valor ?? null;

  const stubs = {
    "@sentry/nextjs": sentry,
    "@/lib/supabase/admin": { createAdminClient: () => ({ rpc: rpc("service_role", () => null) }) },
    "@/lib/supabase/server": {
      createClient: async () => ({
        auth: { getUser: async () => ({ data: { user: sesion() === null ? null : { id: sesion() } } }) },
        rpc: rpc("authenticated", sesion),
      }),
    },
    "@/lib/supabase/middleware": { updateSession: async () => NextResponse.next() },
    "@/lib/rate-limit": {
      enforce: async () => (frenado() ? { ok: false, error: "Demasiadas solicitudes. Espera un momento e intenta de nuevo." } : { ok: true }),
      check: async () => ({ success: true }),
      getClientIp: () => "203.0.113.7",
    },
    "next/headers": {
      headers: async () => enCurso!.cabeceras,
      cookies: async () => {
        const respuesta = new NextResponse();
        return { set: (cookie: Parameters<typeof respuesta.cookies.set>[0]) => {
          respuesta.cookies.set(cookie as never);
          enCurso!.puestas.append("set-cookie", respuesta.headers.getSetCookie().at(-1)!);
        } };
      },
    },
    "next/navigation": { notFound: () => { throw new Error("NEXT_HTTP_ERROR_FALLBACK;404"); } },
    ...(sinMeta ? {} : { "@/lib/redes/meta-login": metaFingido(db, cofre, pases) }),
  };

  const antes = process.env[BANDERA];
  process.env[BANDERA] = bandera;
  let rutas: Map<string, Record<string, Ruta>>;
  let acciones: Acciones;
  let proxy: (peticion: NextRequest) => Promise<Response>;
  try {
    rutas = new Map(await Promise.all(Object.entries(RUTAS).map(async ([ruta, [archivo]]) => [ruta, await cargarReal<Record<string, Ruta>>(archivo, { stubs })] as const)));
    acciones = await cargarReal<Acciones>("app/(marketplace)/(redes)/vender/redes/actions.ts", { stubs });
    ({ proxy } = await cargarReal<{ proxy: typeof proxy }>("proxy.ts", { stubs }));
  } finally {
    if (antes === undefined) delete process.env[BANDERA];
    else process.env[BANDERA] = antes;
  }

  interface Pedido { metodo?: string; cuerpo?: string; cabeceras?: Record<string, string>; /** La pagina desde donde se pide. Null: alguien escribio la direccion, o es otro sitio. */ desde?: string | null }

  /** Una peticion, por el proxy y hasta su ruta. */
  async function pedir(navegador: Navegador, direccion: string, { metodo = "GET", cuerpo, cabeceras = {}, desde = null }: Pedido = {}): Promise<Response> {
    const url = new URL(direccion);
    const mandadas = navegador.para(url.host, url.pathname);
    const sitio = desde === null ? "none" : new URL(desde).origin === url.origin ? "same-origin" : new URL(desde).host.endsWith("vicinomarket.com") ? "same-site" : "cross-site";
    const headers = new Headers({
      host: url.host, "user-agent": navegador.agente, "sec-fetch-site": sitio,
      ...(mandadas.length > 0 ? { cookie: mandadas.map(({ nombre, valor }) => `${nombre}=${valor}`).join("; ") } : {}),
      ...(desde !== null && metodo !== "GET" ? { origin: new URL(desde).origin } : {}),
      ...cabeceras,
    });
    navegador.pedidas.push(`${metodo} ${url.origin}${url.pathname}${url.search}`);
    peticiones.push({ host: url.host, ruta: url.pathname, cookies: mandadas.map(({ nombre }) => nombre) });
    // En Vercel y en `next dev` la direccion no siempre trae el dominio que se pidio: solo lo dice Host.
    const peticion = () => new NextRequest(`http://localhost:3000${url.pathname}${url.search}`, { method: metodo, headers, ...(cuerpo === undefined ? {} : { body: cuerpo }) });
    let respuesta: Response | null = null;
    if (!sinProxy && correElProxy(url.pathname, Object.fromEntries(headers))) {
      const delProxy = await proxy(peticion());
      if (!delProxy.headers.has("x-middleware-next")) respuesta = delProxy;
    }
    if (!respuesta) {
      const manejador = rutas.get(url.pathname)?.[metodo];
      const params = Promise.resolve({ ...(RUTAS as Record<string, readonly [string, Record<string, string>]>)[url.pathname]?.[1] });
      respuesta = manejador ? await manejador(peticion(), { params }) : new Response("de VICINO", { status: rutas.has(url.pathname) ? 405 : 200 });
    }
    navegador.guardar(url.host, respuesta);
    return respuesta;
  }

  /** Va a una pagina siguiendo las redirecciones. */
  async function visitar(navegador: Navegador, direccion: string, pedido: Pedido = {}): Promise<{ respuesta: Response; html: string; url: string }> {
    let [url, respuesta] = [direccion, await pedir(navegador, direccion, pedido)];
    for (let saltos = 0; respuesta.status >= 300 && respuesta.status < 400; saltos += 1) {
      assert.ok(saltos < 5, "da vueltas");
      url = new URL(respuesta.headers.get("location")!, url).toString();
      respuesta = await pedir(navegador, url);
    }
    return { respuesta, html: await respuesta.text(), url };
  }

  /** Una accion del servidor, tocada en «Mis redes» con ese navegador. */
  async function enMisRedes<T>(navegador: Navegador, accion: (acciones: Acciones) => Promise<T>, host = new URL(VICINO).host): Promise<T> {
    enCurso = { navegador, cabeceras: new Headers({ host, "user-agent": navegador.agente }), puestas: new Headers() };
    try {
      const resultado = await accion(acciones);
      navegador.guardar(host, new Response(null, { headers: enCurso.puestas }));
      return resultado;
    } finally {
      enCurso = null;
    }
  }

  return { pedir, visitar, enMisRedes, sentry, pases, argumentos, peticiones };
}
export type Servidor = Awaited<ReturnType<typeof encender>>;

export const boletoDe = (irA: string): string => new URL(irA).hash.replace("#boleto=", "");
/** A donde lleva «Volver a VICINO». */
export const regresoDe = (html: string): string => /<a class="boton" href="([^"]+)">Volver a VICINO<\/a>/.exec(html)?.[1] ?? assert.fail("no hay a donde volver");
export const comprobanteDe = (html: string): string => new URL(regresoDe(html)).hash.replace("#conexion=", "");
export const textoDe = (html: string): string =>
  html.replace(/<(style|title|noscript)>[\s\S]*?<\/\1>/g, " ").replace(/<[^>]+>/g, "").replace(/&#39;/g, "'").replace(/\s+/g, " ").trim();
