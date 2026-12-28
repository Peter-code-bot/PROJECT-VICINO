/**
 * Arnes del viaje de «Mis redes»: el proxy, las rutas y las acciones de verdad sobre la base de PGlite, con un navegador y
 * un Meta fingidos. El canje con Meta tambien es fingido, salvo que se le de un Meta (lib/pruebas/meta-falso.ts): entonces
 * corre el modulo de verdad contra el.
 *
 * El navegador fingido guarda y manda cookies con las reglas de uno de verdad (Domain, Path, __Host-, Max-Age), dice de
 * donde viene cada peticion y sigue las redirecciones. Nada de esto paso por un navegador, un telefono ni Meta.
 */
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "../../apps/web/node_modules/next/server";
import { cargarReal, espia, sentryEspia } from "../../apps/web/lib/pruebas/cargar-real";
import { correElProxy } from "../../apps/web/lib/pruebas/matcher-de-proxy";
import { crearSupabaseFalso } from "../../apps/web/lib/pruebas/supabase-falso";
import type { ConexionDeRed } from "../../apps/web/lib/redes/estados-de-conexion";
import { como, entorno, idDeMeta, llamar, nuevaLlave, type Base, type Cofre, type Cuenta, type ErrorDeLaBase, type Fila, type Papel, type Red } from "./pglite-redes";

export const VICINO = "https://vicinomarket.com";
export const CONECTAR = "https://conectar.vicinomarket.com";
const BANDERA = "NEXT_PUBLIC_VICINO_CONECTAR_REDES";
const BANDEJA = "NEXT_PUBLIC_VICINO_BANDEJA_META";
const BANDEJA_DE_WHATSAPP = "NEXT_PUBLIC_VICINO_BANDEJA_WHATSAPP";
const DE_LA_APP = "Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/140 Mobile Safari/537.36 VICINO-Android";
const DE_LA_WEB = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1";

type Entorno = Record<string, string | undefined>;
const DE_LA_MISMA_APP = randomBytes(16).toString("hex");
/** Lo que el servidor tiene configurado para hablar con Meta, inventado en cada corrida. */
export const CONFIGURADO = {
  META_APP_ID: idDeMeta(), META_APP_SECRET: DE_LA_MISMA_APP, WHATSAPP_APP_SECRET: DE_LA_MISMA_APP,
  META_LOGIN_CONFIG_MESSENGER: idDeMeta(), META_LOGIN_CONFIG_INSTAGRAM: idDeMeta(), META_LOGIN_CONFIG_WHATSAPP: idDeMeta(),
  CRON_SECRET: randomBytes(16).toString("hex"), ...entorno(1),
};

/** Corre algo con ese entorno, y despues lo deja como estaba. */
export async function conEntorno<T>(env: Entorno, hacer: () => Promise<T>): Promise<T> {
  const poner = (valores: Entorno) => {
    for (const [variable, valor] of Object.entries(valores)) {
      if (valor === undefined) delete process.env[variable];
      else process.env[variable] = valor;
    }
  };
  const antes = Object.fromEntries(Object.keys(env).map((variable) => [variable, process.env[variable]]));
  poner(env);
  try {
    return await hacer();
  } finally {
    poner(antes);
  }
}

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
  /** Todo lo que le contestaron: paginas, cabeceras y lo que devuelve cada accion. */
  readonly recibidas: string[] = [];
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

/** Lo que hace lib/redes/meta-login.ts, sin hablar con Meta y con el cofre y la base de verdad. */
function canjeFingido(db: Base, cofre: Cofre, pases: string[]) {
  return {
    direccionEnMeta: (red: Red, estado: string) => (red === "whatsapp" ? null : `https://www.facebook.com/dialog/oauth?config=${red}&state=${estado}`),
    ventanaDeWhatsApp: (estado: string) => ({ app: CONFIGURADO.META_APP_ID, version: "v27.0", configuracion: CONFIGURADO.META_LOGIN_CONFIG_WHATSAPP, estado }),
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

/**
 * Meta con la cuenta ya conectada: da la llave de cualquier pagina, dice que cualquier numero esta en la nube, prende los
 * avisos que se le piden y deja leer los mensajes. Al prender los de WhatsApp no se manda nada.
 */
function metaQueDiceQueSi(): typeof fetch {
  const avisos = new Map<string, string[]>();
  return async (entrada, opciones) => {
    const [, , cuenta = "", que] = new URL(String(entrada)).pathname.split("/");
    if (que === undefined) return Response.json({ id: cuenta, access_token: nuevaLlave(), is_on_biz_app: true, platform_type: "CLOUD_API" });
    if (opciones?.method !== "POST") {
      const suya = { id: CONFIGURADO.META_APP_ID, subscribed_fields: avisos.get(cuenta) };
      return Response.json({ data: [{ ...suya, whatsapp_business_api_data: suya }] });
    }
    avisos.set(cuenta, opciones.body ? (JSON.parse(String(opciones.body)) as { subscribed_fields: string }).subscribed_fields.split(",") : []);
    return Response.json({ success: true });
  };
}

// --- El servidor ---

const OPERADORES: Record<string, (columna: string, n: number) => string> = {
  eq: (columna, n) => `${columna}::text = $${n}`,
  ilike: (columna, n) => `${columna}::text ilike $${n}`,
  in: (columna, n) => `${columna}::text = any($${n})`,
  gte: (columna, n) => `${columna} >= $${n}`,
  lte: (columna, n) => `${columna} <= $${n}`,
};

/** Lo que pide supabase-js de una tabla, en SQL. Solo lo que usa la app aqui: con otra cosa truena, en vez de no filtrar. */
function consulta(tabla: string, url: string): { sql: string; valores: unknown[] } {
  const donde: string[] = [];
  const valores: unknown[] = [];
  let columnas = "*";
  let orden = "";
  let tope = "";
  for (const [columna, valor] of new URL(url).searchParams) {
    if (columna === "select") {
      // Una columna que la base no tiene tiene que fallar, como en la de verdad. Lo de otra tabla o con otro nombre va con todas.
      if (/^[\w,]+$/.test(valor)) columnas = valor;
      continue;
    }
    if (columna === "limit") {
      tope = ` limit ${Number(valor)}`;
      continue;
    }
    if (columna === "order") {
      orden = ` order by ${valor.replace(".", " ")}`;
      continue;
    }
    const [, operador = "", contra = ""] = /^(\w+)\.(.*)$/.exec(valor) ?? [];
    const comparar = OPERADORES[operador] ?? assert.fail(`${tabla}: este arnes no sabe filtrar ${columna}=${valor}`);
    valores.push(operador === "in" ? contra.slice(1, -1).split(",") : contra);
    donde.push(comparar(columna, valores.length));
  }
  return { sql: `select ${columnas} from public.${tabla}${donde.length > 0 ? ` where ${donde.join(" and ")}` : ""}${orden}${tope}`, valores };
}

/** Una sesion de quien acaba de entrar: es lo que pide borrar la cuenta. */
function recienIdentificada(): string {
  const parte = (algo: unknown) => Buffer.from(JSON.stringify(algo)).toString("base64url");
  return `${parte({})}.${parte({ amr: [{ method: "password", timestamp: Math.floor(Date.now() / 1000) }] })}.firma`;
}

type Ruta = (peticion: NextRequest, contexto: { params: Promise<Record<string, string>> }) => Promise<Response>;
export interface Acciones {
  empezarConexion(red: unknown): Promise<{ irA: string } | { error: string }>;
  verConexion(comprobante: unknown): Promise<{ red: Red; cuentas: Array<{ id: string; nombre: string }> } | { error: string }>;
  confirmarConexion(comprobante: unknown, cuenta: unknown): Promise<{ conexion: ConexionDeRed } | { error: string }>;
  comprobarConexion(red: unknown): Promise<{ conexion: ConexionDeRed } | { error: string }>;
  desconectarConexion(red: unknown): Promise<{ conexion: ConexionDeRed } | { error: string }>;
  quitarConexion(red: unknown, canal: unknown): Promise<{ conexion: ConexionDeRed } | { error: string }>;
}
type Conexiones = typeof import("../../apps/web/lib/redes/conexiones");
type AccionesDelPanel = typeof import("../../apps/web/app/admin/redes/actions") & typeof import("../../apps/web/app/admin/whatsapp/actions");
type Habilitadas = typeof import("../../apps/web/app/admin/redes/tiendas-habilitadas");
type AccionesDeBorrado = typeof import("../../apps/web/app/admin/redes/acciones-de-borrado");
type Solicitudes = typeof import("../../apps/web/app/admin/redes/solicitudes-de-borrado");
/** Lo que el equipo puede tocar en el panel, y lo que lee. */
type Panel = AccionesDelPanel & AccionesDeBorrado & Solicitudes & { habilitadas: () => ReturnType<Habilitadas["tiendasHabilitadas"]> };
const RUTAS = {
  "/api/redes/boleto": ["app/api/redes/boleto/route.ts", {}],
  "/api/redes/vuelta": ["app/api/redes/vuelta/route.ts", {}],
  "/api/redes/whatsapp/codigo": ["app/api/redes/whatsapp/codigo/route.ts", {}],
  "/api/redes/cancelar": ["app/api/redes/cancelar/route.ts", {}],
  "/conectar/listo": ["app/conectar/listo/route.ts", {}],
  "/conectar/instagram": ["app/conectar/[red]/route.ts", { red: "instagram" }],
  "/conectar/messenger": ["app/conectar/[red]/route.ts", { red: "messenger" }],
  "/conectar/whatsapp": ["app/conectar/[red]/route.ts", { red: "whatsapp" }],
} as const;

export interface OpcionesDelServidor {
  bandera?: string;
  /** La bandeja de WhatsApp. Apagada, WhatsApp no se puede conectar. */
  bandejaDeWhatsApp?: string;
  /** La de Instagram y Messenger. Apagada, no se puede conectar ninguna de las dos. */
  bandejaDeMeta?: string;
  /** Lo que cambia de lo configurado. */
  env?: Entorno;
  /** Con el modulo que habla con Meta, contra este. Sin el, el canje es fingido. */
  meta?: { fetch: typeof fetch };
  /** Las rutas solas, sin el proxy delante. */
  sinProxy?: boolean;
  /** El freno contesta que no. */
  frenado?: () => boolean;
  /** Antes de cada llamada a la base, con el nombre de la funcion o de la tabla y quien la pide: si lanza, falla; si devuelve algo (o una promesa de algo), eso es lo que contesta. */
  alLlamar?: (funcion: string, papel: Papel) => unknown;
}

/** VICINO encendido, sobre esa base. */
export async function encender(
  db: Base, cofre: Cofre, { bandera = "1", bandejaDeWhatsApp: conSuBandeja = "1", bandejaDeMeta = "1", env = {}, meta, sinProxy = false, frenado = () => false, alLlamar = () => {} }: OpcionesDelServidor = {},
) {
  const suEntorno: Entorno = { ...CONFIGURADO, ...env };
  const sentry = { ...sentryEspia(), flush: espia<[number]>() };
  /** Todo lo que no puede salir en un aviso, en la consola ni en una direccion. */
  const pases: string[] = [];
  const argumentos: Fila[] = [];
  const peticiones: Array<{ host: string; ruta: string; cookies: string[] }> = [];
  /** Las pantallas que se vuelven a leer despues de una accion. */
  const revalidadas: string[] = [];
  /** La peticion que atiende una accion: de ahi salen la sesion, las cabeceras y las cookies. */
  let enCurso: { navegador: Navegador; cabeceras: Headers; puestas: Headers } | null = null;

  const rpc = (papel: Papel, persona: () => string | null) => async (funcion: string, args: Fila = {}) => {
    argumentos.push(args);
    try {
      const otraCosa = await alLlamar(funcion, papel);
      if (otraCosa !== undefined) return { data: otraCosa, error: null };
      return { data: await llamar<unknown>(db, papel, persona(), funcion, args), error: null };
    } catch (error) {
      const { code = "", message, detail: details = null, hint = null } = error as ErrorDeLaBase & { hint?: string };
      return { data: null, error: Object.assign(new Error(message), { name: "PostgrestError", code, details, hint }) };
    }
  };
  const sesion = () => enCurso?.navegador.para(new URL(VICINO).host, "/").find(({ nombre }) => nombre.startsWith("sb-"))?.valor ?? null;
  /** Leer una tabla, como lo pide supabase-js: quien decide que filas salen es la RLS de la base. */
  const tablasDe = (papel: Papel, persona: () => string | null) => crearSupabaseFalso({ usuario: null, alPedir: async ({ recurso, url }) => {
    const { sql, valores } = consulta(recurso, url);
    try {
      const otraCosa = await alLlamar(recurso, papel);
      return { status: 200, body: otraCosa ?? await como(db, papel, persona(), sql, valores) };
    } catch (error) {
      const { code = "", message } = error as ErrorDeLaBase;
      return { status: 500, body: { code, message, details: null, hint: null } };
    }
  } }).cliente;
  const createClient = async () => ({
    auth: {
      getUser: async () => ({ data: { user: sesion() === null ? null : { id: sesion() } } }),
      getSession: async () => ({ data: { session: sesion() === null ? null : { access_token: recienIdentificada(), user: { id: sesion() } } } }),
      signOut: async () => ({ error: null }),
    },
    rpc: rpc("authenticated", sesion),
    from: tablasDe("authenticated", sesion).from,
  });
  const nadie = () => null;

  const canje = canjeFingido(db, cofre, pases);
  const stubs = {
    "@sentry/nextjs": sentry,
    "@/lib/supabase/admin": { createAdminClient: () => ({ rpc: rpc("service_role", nadie), from: tablasDe("service_role", nadie).from }) },
    "@/lib/supabase/server": { createClient },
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
    "next/cache": { revalidatePath: (ruta: string) => { revalidadas.push(ruta); } },
    ...(meta ? {} : { "@/lib/redes/meta-login": canje, "./meta-login": canje }),
  };
  // Nada de aqui sale a la red: quien contesta por Meta es siempre fingido.
  const opciones = { stubs, globales: { fetch: meta?.fetch ?? metaQueDiceQueSi() } };

  const { rutas, acciones, proxy, conexiones } = await conEntorno({ [BANDERA]: bandera, [BANDEJA]: bandejaDeMeta, [BANDEJA_DE_WHATSAPP]: conSuBandeja }, async () => ({
    rutas: new Map(await Promise.all(Object.entries(RUTAS).map(async ([ruta, [archivo]]) => [ruta, await cargarReal<Record<string, Ruta>>(archivo, opciones)] as const))),
    acciones: await cargarReal<Acciones>("app/(marketplace)/(redes)/vender/redes/actions.ts", opciones),
    proxy: (await cargarReal<{ proxy: (peticion: NextRequest) => Promise<Response> }>("proxy.ts", opciones)).proxy,
    conexiones: await cargarReal<Conexiones>("lib/redes/conexiones.ts", opciones),
  }));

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
      respuesta = manejador ? await conEntorno(suEntorno, () => manejador(peticion(), { params })) : new Response("de VICINO", { status: rutas.has(url.pathname) ? 405 : 200 });
    }
    navegador.guardar(url.host, respuesta);
    navegador.recibidas.push(JSON.stringify([...respuesta.headers]), await respuesta.clone().text());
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
      const resultado = await conEntorno(suEntorno, () => accion(acciones));
      navegador.guardar(host, new Response(null, { headers: enCurso.puestas }));
      navegador.recibidas.push(JSON.stringify(resultado));
      return resultado;
    } finally {
      enCurso = null;
    }
  }

  /**
   * Borra su cuenta de VICINO con la ruta de verdad. `funcion` es la que borra los datos, que corre en Supabase.
   * `despues` corre lo que la ruta deja para cuando ya contesto.
   */
  async function darDeBaja(navegador: Navegador, funcion: () => Promise<Response>, { bandeja = "1", bandejaDeWhatsApp = "1" } = {}) {
    const pendientes: Array<() => unknown> = [];
    const banderas = { [BANDERA]: bandera, [BANDEJA]: bandeja, [BANDEJA_DE_WHATSAPP]: bandejaDeWhatsApp };
    const { POST } = await conEntorno(banderas, () => cargarReal<{ POST: (peticion: Request) => Promise<Response> }>("app/api/account/delete/route.ts", {
      stubs: { ...stubs, "next/server": { NextResponse, after: (tarea: () => unknown) => { pendientes.push(tarea); } } },
      globales: { fetch: (async (entrada, init) => (String(entrada).endsWith("/functions/v1/delete-account") ? funcion() : opciones.globales.fetch(entrada, init))) as typeof fetch },
    }));
    enCurso = { navegador, cabeceras: new Headers(), puestas: new Headers() };
    try {
      const cuerpo = JSON.stringify({ confirmText: "ELIMINAR", userId: sesion() });
      const respuesta = await conEntorno(suEntorno, () => POST(new Request(`${VICINO}/api/account/delete`, { method: "POST", body: cuerpo })));
      navegador.recibidas.push(JSON.stringify([...respuesta.headers]), await respuesta.clone().text());
      return { respuesta, despues: () => conEntorno(suEntorno, async () => { await Promise.all(pendientes.splice(0).map((tarea) => tarea())); }) };
    } finally {
      enCurso = null;
    }
  }

  /** El panel del equipo, con las dos bandejas encendidas y la sesion de ese navegador. */
  async function enElPanel<T>(navegador: Navegador, hacer: (panel: Panel) => Promise<T>): Promise<T> {
    const [acciones, deWhatsApp, { tiendasHabilitadas }, deBorrado, solicitudes] = await conEntorno({ [BANDERA]: bandera, [BANDEJA]: "1", [BANDEJA_DE_WHATSAPP]: "1" }, () => Promise.all([
      cargarReal<AccionesDelPanel>("app/admin/redes/actions.ts", opciones),
      cargarReal<AccionesDelPanel>("app/admin/whatsapp/actions.ts", opciones),
      cargarReal<Habilitadas>("app/admin/redes/tiendas-habilitadas.ts", opciones),
      cargarReal<AccionesDeBorrado>("app/admin/redes/acciones-de-borrado.ts", opciones),
      cargarReal<Solicitudes>("app/admin/redes/solicitudes-de-borrado.ts", opciones),
    ]));
    return enMisRedes(navegador, async () => hacer({ ...acciones, ...deWhatsApp, ...deBorrado, ...solicitudes, habilitadas: async () => tiendasHabilitadas((await createClient()) as never) }));
  }

  /** La revision de cada dia, como la pide el reloj de Vercel. `aLaVez`: cuantas corridas empiezan juntas. */
  async function revisar({ aLaVez = 1, bandeja = "1", bandejaDeWhatsApp = "1" } = {}): Promise<Array<{ status: number; cuerpo: Fila }>> {
    const { GET } = await conEntorno({ [BANDERA]: bandera, [BANDEJA]: bandeja, [BANDEJA_DE_WHATSAPP]: bandejaDeWhatsApp }, () =>
      cargarReal<{ GET: (peticion: NextRequest) => Promise<Response> }>("app/api/cron/redes-revision/route.ts", opciones));
    return conEntorno(suEntorno, () => Promise.all(Array.from({ length: aLaVez }, async () => {
      const respuesta = await GET(new NextRequest(`${VICINO}/api/cron/redes-revision`, { headers: { authorization: `Bearer ${suEntorno.CRON_SECRET}` } }));
      return { status: respuesta.status, cuerpo: (await respuesta.json()) as Fila };
    })));
  }

  /** Las tres redes como las ensena la pagina a quien tiene esa sesion. */
  const verMisRedes = (navegador: Navegador): Promise<ConexionDeRed[]> => enMisRedes(navegador, async () =>
    conexiones.conexionesDe(await conexiones.leerLasSuyas((await createClient()) as never, sesion()!)));

  return { pedir, visitar, enMisRedes, enElPanel, verMisRedes, darDeBaja, revisar, sentry, pases, argumentos, peticiones, revalidadas };
}
export type Servidor = Awaited<ReturnType<typeof encender>>;

export const boletoDe = (irA: string): string => new URL(irA).hash.replace("#boleto=", "");
/** A donde lleva «Volver a VICINO». */
export const regresoDe = (html: string): string => /<a class="boton" href="([^"]+)">Volver a VICINO<\/a>/.exec(html)?.[1] ?? assert.fail("no hay a donde volver");
export const comprobanteDe = (html: string): string => new URL(regresoDe(html)).hash.replace("#conexion=", "");
export const textoDe = (html: string): string =>
  html.replace(/<(style|title|noscript)>[\s\S]*?<\/\1>/g, " ").replace(/<[^>]+>/g, "").replace(/&#39;/g, "'").replace(/\s+/g, " ").trim();
