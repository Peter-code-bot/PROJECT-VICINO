/**
 * POST /api/chat/como de verdad, empaquetado en memoria con el arnes de
 * scripts/test-s04b-server.ts. Solo se simulan los bordes:
 * - @supabase/supabase-js: el cliente es el real, sobre un GoTrue y un
 *   PostgREST falsos; el doble anota con que se creo cada cliente.
 * - @/lib/rate-limit: anota cada llave.
 * - @sentry/nextjs, @/lib/revalidate-session y next/cache: anotan.
 * - @/lib/supabase/server y next/headers: lanzan si se llaman. La ruta nunca
 *   lee la cookie.
 * Nada sale a la red ni se lee ningun archivo .env.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";
import path from "node:path";
import vm from "node:vm";

const web = path.resolve(__dirname, "../apps/web");
const localRequire = createRequire(path.join(web, "package.json"));
const esbuild = localRequire(localRequire.resolve("esbuild", { paths: [localRequire.resolve("tsx")] }));
const supabaseJs = localRequire("@supabase/supabase-js");
const { sendMessageSchema } = localRequire("@vicino/shared");

const ORIGEN = "https://vicino.sintetico.invalid";
const RUTA = `${ORIGEN}/api/chat/como`;
const SUPABASE = "https://supabase.sintetico.invalid";
const ANON = "anon-sintetica";
const A = "00000000-0000-4000-8000-00000000000a"; // la cuenta activa: la de la cookie
const B = "00000000-0000-4000-8000-00000000000b"; // la cuenta dormida: la del token
const C = "00000000-0000-4000-8000-00000000000c"; // ajena al chat
const CHAT = "10000000-0000-4000-8000-000000000001";
const MENSAJE = "30000000-0000-4000-8000-000000000001";
const PUBLICACION = "40000000-0000-4000-8000-000000000001";
const RESPUESTA_A = "50000000-0000-4000-8000-000000000001";
const CONTEXTO = "60000000-0000-4000-8000-000000000001";
/** Tres partes base64url, con la forma de un JWT. Sinteticos. */
const TOKEN_B = "cabecera-sintetica.carga-de-b.firma-de-b";
const TOKEN_VENCIDO = "cabecera-sintetica.carga-vencida.firma-vencida";
const TOKEN_REVOCADO = "cabecera-sintetica.carga-revocada.firma-revocada";
const TOKEN_REVOCADO_VIEJO = "cabecera-sintetica.carga-revocada-vieja.firma-revocada-vieja";
const TOKEN_BORRADO = "cabecera-sintetica.carga-borrada.firma-borrada";
const COOKIE_A = "sb-sintetico-auth-token=base64-cookie-de-a";
const ENV: Readonly<Record<string, string | undefined>> = {
  NEXT_PUBLIC_VICINO_BANDEJA_UNIFICADA: "1",
  NEXT_PUBLIC_SUPABASE_URL: SUPABASE,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: ANON,
};
const USUARIO_B = { id: B, aud: "authenticated", role: "authenticated", email: "b@sintetico.invalid" };

/** Lo que se crea dentro del vm sale de otro realm: se compara en JSON. */
const plain = <T>(valor: T): T => JSON.parse(JSON.stringify(valor));

type Limite = { ok: true } | { ok: false; error: string };
type GoTrue = "ok" | "500" | "502" | "503" | "504" | "429" | "red";

interface Chat {
  comprador_id: string;
  vendedor_id: string;
}

interface ErrorPostgrest {
  status: number;
  code: string;
  message: string;
}

interface Peticion {
  metodo: string;
  url: URL;
  cuerpo: unknown;
  autorizacion: string | null;
  apikey: string | null;
  cookie: string | null;
  accept: string | null;
}

interface Estado {
  env: Record<string, string | undefined>;
  rate: Limite;
  rateLanza: boolean;
  goTrue: GoTrue;
  chat: Chat | null;
  errorInsert: ErrorPostgrest | null;
  llaves: unknown[];
  clientes: Array<{ url: unknown; llave: unknown; opciones: unknown }>;
  peticiones: Peticion[];
  sentry: Array<{ error: unknown; contexto: unknown }>;
  revalidadas: unknown[];
  cookieUsada: string[];
  supabaseJs: unknown;
  crearCliente: (url: unknown, llave: unknown, opciones: unknown) => unknown;
  transporte: (entrada: unknown, init?: RequestInit) => Promise<Response>;
}

type Ajustes = Partial<Pick<Estado, "env" | "rate" | "rateLanza" | "goTrue" | "chat" | "errorInsert">>;

/** Los modulos que la ruta no debe tocar de verdad. Leen `globalThis.state` del vm. */
const dobles: Record<string, string> = {
  "server-only": "export {};",
  "@supabase/supabase-js": [
    "const real = () => globalThis.state.supabaseJs;",
    "export const createClient = (url, llave, opciones) => globalThis.state.crearCliente(url, llave, opciones);",
    "export const isAuthApiError = (error) => real().isAuthApiError(error);",
    "export const isAuthSessionMissingError = (error) => real().isAuthSessionMissingError(error);",
  ].join("\n"),
  "@/lib/rate-limit": [
    "export const writeRateLimit = { nombre: 'write' };",
    "export const chatReadRateLimit = { nombre: 'chat-read' };",
    "export const enforce = async (limite, llave) => {",
    "  globalThis.state.llaves.push([limite.nombre, llave]);",
    "  if (globalThis.state.rateLanza) throw new Error('rate-limit-roto');",
    "  return globalThis.state.rate;",
    "};",
  ].join("\n"),
  "@sentry/nextjs": [
    "export const captureException = (error, contexto) => { globalThis.state.sentry.push({ error, contexto }); return 'sintetico'; };",
    "export const captureMessage = () => 'sintetico';",
  ].join("\n"),
  "@/lib/revalidate-session": "export const revalidatePath = async (ruta) => { globalThis.state.revalidadas.push(ruta); };",
  "@/lib/supabase/server": [
    "export const createClient = async () => {",
    "  globalThis.state.cookieUsada.push('@/lib/supabase/server');",
    "  throw new Error('COOKIE_PROHIBIDA');",
    "};",
  ].join("\n"),
  "next/headers": [
    "export const cookies = async () => { globalThis.state.cookieUsada.push('cookies'); throw new Error('COOKIE_PROHIBIDA'); };",
    "export const headers = async () => { globalThis.state.cookieUsada.push('headers'); throw new Error('COOKIE_PROHIBIDA'); };",
  ].join("\n"),
  "next/cache": [
    "export const revalidatePath = (ruta) => { globalThis.state.revalidadas.push(ruta); };",
    "export const revalidateTag = (etiqueta) => { globalThis.state.revalidadas.push(etiqueta); };",
  ].join("\n"),
};

interface ArgsResolve { path: string }
interface Constructor {
  onResolve(opciones: { filter: RegExp }, fn: (args: ArgsResolve) => { path: string; namespace: string } | undefined): void;
  onLoad(opciones: { filter: RegExp; namespace: string }, fn: (args: ArgsResolve) => { contents: string; loader: string }): void;
}

let empaquetado: Promise<string> | undefined;

function empaquetar(): Promise<string> {
  empaquetado ??= (async () => {
    const salida = await esbuild.build({
      entryPoints: [path.join(web, "app/api/chat/como/route.ts")],
      bundle: true, platform: "node", format: "cjs", packages: "external", write: false,
      tsconfig: path.join(web, "tsconfig.json"),
      plugins: [{
        name: "bordes-de-prueba",
        setup(build: Constructor) {
          build.onResolve({ filter: /.*/ }, (args) =>
            Object.hasOwn(dobles, args.path) ? { path: args.path, namespace: "doble" } : undefined);
          build.onLoad({ filter: /.*/, namespace: "doble" }, (args) => ({ contents: dobles[args.path], loader: "js" }));
        },
      }],
    });
    return salida.outputFiles[0].text as string;
  })();
  return empaquetado;
}

function errorGoTrue(status: number, code: string): Response {
  return Response.json({ code, message: "sintetico" }, { status, headers: { "x-supabase-api-version": "2024-01-01" } });
}

/** GoTrue: cada token sintetico tiene su respuesta; uno desconocido es un JWT invalido. */
function goTrueFalso(estado: Estado, autorizacion: string | null): Response {
  if (estado.goTrue === "red") throw new TypeError("fetch failed");
  if (estado.goTrue !== "ok") return errorGoTrue(Number(estado.goTrue), "sintetico");
  if (autorizacion === `Bearer ${TOKEN_B}`) return Response.json(USUARIO_B);
  if (autorizacion === `Bearer ${TOKEN_REVOCADO}`) return errorGoTrue(403, "session_not_found");
  if (autorizacion === `Bearer ${TOKEN_REVOCADO_VIEJO}`) {
    return Response.json({ error_code: "session_not_found", msg: "sintetico" }, { status: 403 });
  }
  if (autorizacion === `Bearer ${TOKEN_BORRADO}`) return errorGoTrue(404, "user_not_found");
  return errorGoTrue(403, "bad_jwt");
}

/** PostgREST: lo justo para los tres nucleos. No aplica RLS: eso es de la base. */
async function supabaseFalso(estado: Estado, peticion: Peticion): Promise<Response> {
  const ruta = `${peticion.metodo} ${peticion.url.pathname}`;
  if (ruta === "GET /auth/v1/user") return goTrueFalso(estado, peticion.autorizacion);
  if (ruta === "GET /rest/v1/chats") {
    // .single() pide un objeto; .maybeSingle() en un GET pide una lista.
    if (peticion.accept === "application/vnd.pgrst.object+json") {
      return estado.chat
        ? Response.json(estado.chat)
        : Response.json({ code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned", details: "The result contains 0 rows", hint: null }, { status: 406 });
    }
    return Response.json(estado.chat ? [estado.chat] : []);
  }
  if (ruta === "POST /rest/v1/rpc/crear_contexto_consulta_metricas") {
    return Response.json({ estado: "listo", contexto_id: CONTEXTO });
  }
  if (ruta === "POST /rest/v1/messages") {
    const fallo = estado.errorInsert;
    if (fallo) return Response.json({ code: fallo.code, message: fallo.message, details: null, hint: null }, { status: fallo.status });
    return Response.json({ id: MENSAJE }, { status: 201 });
  }
  if (ruta === "POST /rest/v1/rpc/mark_messages_as_read" || ruta === "PATCH /rest/v1/chats") {
    return new Response(null, { status: 204 });
  }
  return Response.json({ message: `inesperado: ${ruta}` }, { status: 500 });
}

function nuevoEstado(ajustes: Ajustes = {}): Estado {
  const estado: Estado = {
    env: { ...ENV },
    rate: { ok: true },
    rateLanza: false,
    goTrue: "ok",
    chat: { comprador_id: A, vendedor_id: B },
    errorInsert: null,
    llaves: [],
    clientes: [],
    peticiones: [],
    sentry: [],
    revalidadas: [],
    cookieUsada: [],
    supabaseJs,
    crearCliente: (url, llave, opciones) => {
      estado.clientes.push({ url, llave, opciones });
      return supabaseJs.createClient(url, llave, opciones);
    },
    transporte: async (entrada, init) => {
      const cabeceras = new Headers(init?.headers);
      const peticion: Peticion = {
        metodo: init?.method ?? "GET",
        url: new URL(entrada instanceof Request ? entrada.url : String(entrada)),
        cuerpo: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
        autorizacion: cabeceras.get("authorization"),
        apikey: cabeceras.get("apikey"),
        cookie: cabeceras.get("cookie"),
        accept: cabeceras.get("accept"),
      };
      estado.peticiones.push(peticion);
      return supabaseFalso(estado, peticion);
    },
    ...ajustes,
  };
  return estado;
}

interface Ruta {
  POST: (request: Request) => Promise<Response>;
}

async function cargar(estado: Estado): Promise<Ruta> {
  const modulo = { exports: {} as Record<string, unknown> };
  const contexto = vm.createContext({
    module: modulo, exports: modulo.exports, require: localRequire, state: estado,
    process: { env: estado.env },
    fetch: (entrada: unknown, init?: RequestInit) => estado.transporte(entrada, init),
    console, URL, URLSearchParams, Headers, Request, Response, ReadableStream, TextDecoder, TextEncoder,
    AbortController, AbortSignal, DOMException, setTimeout, clearTimeout, setInterval, clearInterval,
  });
  new vm.Script(await empaquetar(), { filename: "ruta-chat-como.cjs" }).runInContext(contexto);
  if (typeof modulo.exports.POST !== "function") throw new Error("route.ts no exporta POST");
  return { POST: modulo.exports.POST as Ruta["POST"] };
}

interface OpcionesPeticion {
  origen?: string | null;
  autorizacion?: string | null;
  cookie?: string | null;
  cuerpo?: unknown;
  crudo?: string | ReadableStream<Uint8Array>;
}

/** Por defecto: mismo origen, el token de B y la cookie de A. */
function peticion(opciones: OpcionesPeticion = {}): Request {
  const cabeceras = new Headers({ "content-type": "application/json" });
  const origen = opciones.origen === undefined ? ORIGEN : opciones.origen;
  if (origen !== null) cabeceras.set("origin", origen);
  const autorizacion = opciones.autorizacion === undefined ? `Bearer ${TOKEN_B}` : opciones.autorizacion;
  if (autorizacion !== null) cabeceras.set("authorization", autorizacion);
  const cookie = opciones.cookie === undefined ? COOKIE_A : opciones.cookie;
  if (cookie !== null) cabeceras.set("cookie", cookie);
  const cuerpo = opciones.crudo ?? JSON.stringify(opciones.cuerpo ?? { accion: "leer", chatId: CHAT });
  const init: RequestInit & { duplex: "half" } = { method: "POST", headers: cabeceras, body: cuerpo, duplex: "half" };
  return new Request(RUTA, init);
}

interface Respuesta {
  status: number;
  cuerpo: unknown;
  respuesta: Response;
}

async function pedir(estado: Estado, request: Request): Promise<Respuesta> {
  const ruta = await cargar(estado);
  const respuesta = await ruta.POST(request);
  const texto = await respuesta.text();
  return { status: respuesta.status, cuerpo: texto === "" ? null : JSON.parse(texto), respuesta };
}

function rutas(estado: Estado): string[] {
  return estado.peticiones.map((p) => `${p.metodo} ${p.url.pathname}`);
}

/** Ni Auth, ni base, ni cliente, ni rate limit. */
function sinTocarNada(estado: Estado): void {
  assert.deepEqual(rutas(estado), []);
  assert.equal(estado.clientes.length, 0);
  assert.deepEqual(plain(estado.llaves), []);
}

function enviar(texto: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { accion: "enviar", chatId: CHAT, texto, ...extra };
}

function adjunto(autor: string, indice = 0): Record<string, unknown> {
  return { path: `${CHAT}/${autor}/foto-${indice}.jpg`, tipo: "image", w: 800, h: 600 };
}

function cuerpoDe(peticion: Peticion | undefined): Record<string, unknown> {
  assert.ok(peticion, "falta la peticion");
  return peticion.cuerpo as Record<string, unknown>;
}

test("con el interruptor apagado, 404 no-store sin tocar Auth ni la base", async () => {
  for (const valor of [undefined, "", "0", "true", "1 "]) {
    const estado = nuevoEstado({ env: { ...ENV, NEXT_PUBLIC_VICINO_BANDEJA_UNIFICADA: valor } });
    // Ni el origen ajeno ni la falta de token cuentan: con el interruptor apagado la ruta no existe.
    for (const request of [
      peticion({ cuerpo: enviar("hola") }),
      peticion({ origen: "https://ajeno.invalid", autorizacion: null, crudo: "{roto" }),
    ]) {
      const r = await pedir(estado, request);
      assert.equal(r.status, 404, `interruptor ${String(valor)}`);
      assert.equal(r.respuesta.headers.get("cache-control"), "no-store");
      assert.equal(request.bodyUsed, false, "no lee el cuerpo");
    }
    sinTocarNada(estado);
    assert.deepEqual(estado.sentry, []);
  }
});

test("sin Authorization 401 sin llamar a Auth ni a la base, aunque venga cookie", async () => {
  // La cookie trae la sesion de A y hasta un token con buena forma: no se usa.
  const cookie = `${COOKIE_A}; vicino_token=${TOKEN_B}`;
  for (const autorizacion of [null, "", "Basic x", `bearer ${TOKEN_B}`, "Bearer aaa.bbb", `Bearer ${TOKEN_B}.ddd`]) {
    const estado = nuevoEstado();
    const request = peticion({ autorizacion, cookie, cuerpo: enviar("hola") });
    const r = await pedir(estado, request);
    assert.equal(r.status, 401, String(autorizacion));
    assert.deepEqual(r.cuerpo, { error: "sesion" });
    assert.equal(request.bodyUsed, false, "no lee el cuerpo");
    sinTocarNada(estado);
    assert.deepEqual(estado.cookieUsada, []);
  }
});

test("Origin ajeno 403 antes de todo", async () => {
  for (const origen of ["https://ajeno.invalid", null, "null", "http://vicino.sintetico.invalid", `${ORIGEN}.ajeno.invalid`]) {
    const estado = nuevoEstado();
    // Sin token y con el cuerpo roto: el origen se mira primero.
    const request = peticion({ origen, autorizacion: null, crudo: "{roto" });
    const r = await pedir(estado, request);
    assert.equal(r.status, 403, String(origen));
    assert.deepEqual(r.cuerpo, { error: "origen" });
    assert.equal(request.bodyUsed, false, "no lee el cuerpo");
    sinTocarNada(estado);
  }
});

test("cuerpo inválido 400", { timeout: 10_000 }, async () => {
  const base = JSON.stringify(enviar(""));
  const deLargo = (largo: number, letra = "x") => JSON.stringify(enviar(letra.repeat(largo - base.length)));
  assert.equal(deLargo(16_385).length, 16_385);
  const casos: Array<[string, string]> = [
    ["JSON roto", '{"accion":"leer",'],
    ["sin cuerpo", ""],
    ["un arreglo", "[]"],
    ["null", "null"],
    ["accion desconocida", JSON.stringify({ accion: "borrar", chatId: CHAT })],
    ["sin accion", JSON.stringify({ chatId: CHAT })],
    ["chatId que no es uuid", JSON.stringify({ accion: "leer", chatId: "1" })],
    ["chatId que no es uuid al ocultar", JSON.stringify({ accion: "ocultar", chatId: `${CHAT}/../otro` })],
    ["chatId que no es uuid al enviar", JSON.stringify(enviar("hola", { chatId: "no-es-uuid" }))],
    ["texto que no es string", JSON.stringify(enviar("", { texto: 5 }))],
    ["sin texto", JSON.stringify({ accion: "enviar", chatId: CHAT })],
    ["21 adjuntos", JSON.stringify(enviar("", { adjuntos: Array.from({ length: 21 }, (_, i) => adjunto(B, i)) }))],
    ["un adjunto sin forma", JSON.stringify(enviar("hola", { adjuntos: [{ path: 5 }] }))],
    ["inquiryProductId que no es uuid", JSON.stringify(enviar("hola", { inquiryProductId: "x" }))],
    ["replyToMessageId que no es uuid", JSON.stringify(enviar("hola", { replyToMessageId: 7 }))],
    ["clave que no es uuid", JSON.stringify(enviar("hola", { clave: "x" }))],
    ["mas de 16 KB", deLargo(16_385)],
  ];
  for (const [nombre, crudo] of casos) {
    const estado = nuevoEstado();
    const r = await pedir(estado, peticion({ crudo }));
    assert.equal(r.status, 400, nombre);
    assert.deepEqual(r.cuerpo, { error: "datos" }, nombre);
    sinTocarNada(estado);
  }

  // El tope cuenta caracteres, no bytes: 16 384 justos pasan, aunque sean ñ de
  // dos bytes, y siguen al paso 4 (el texto es demasiado largo para un mensaje).
  for (const letra of ["x", "ñ"]) {
    const estado = nuevoEstado();
    const r = await pedir(estado, peticion({ crudo: deLargo(16_384, letra) }));
    assert.equal(r.status, 422, letra);
    assert.deepEqual(r.cuerpo, { error: "Mensaje inválido" });
    sinTocarNada(estado);
  }

  // Un cuerpo sin fin se corta en el tope: no se lee entero.
  let trozos = 0;
  const sinFin = new ReadableStream<Uint8Array>({
    pull(controlador) {
      trozos += 1;
      controlador.enqueue(new TextEncoder().encode("x".repeat(1024)));
    },
  });
  const estado = nuevoEstado();
  const r = await pedir(estado, peticion({ crudo: sinFin }));
  assert.equal(r.status, 400);
  assert.deepEqual(r.cuerpo, { error: "datos" });
  assert.ok(trozos < 40, `leyo ${trozos} trozos de 1 KB`);
  sinTocarNada(estado);
});

test("token vencido o revocado 401; Auth caído 503", async (t) => {
  const credenciales: Array<[string, string]> = [
    ["vencido", TOKEN_VENCIDO],
    ["revocado (session_not_found)", TOKEN_REVOCADO],
    ["revocado, formato viejo", TOKEN_REVOCADO_VIEJO],
    ["cuenta borrada", TOKEN_BORRADO],
  ];
  for (const [nombre, token] of credenciales) {
    const estado = nuevoEstado();
    const r = await pedir(estado, peticion({ autorizacion: `Bearer ${token}`, cuerpo: enviar("hola") }));
    assert.equal(r.status, 401, nombre);
    assert.deepEqual(r.cuerpo, { error: "sesion" });
    assert.deepEqual(rutas(estado), ["GET /auth/v1/user"]);
    assert.equal(estado.peticiones[0]?.autorizacion, `Bearer ${token}`);
    assert.deepEqual(plain(estado.llaves), [], "sin identidad no hay rate limit ni base");
    assert.deepEqual(estado.sentry, []);
  }

  t.mock.method(console, "error", () => undefined); // auth-js registra el fallo de red
  for (const caido of ["503", "502", "504", "500", "429", "red"] as const) {
    const estado = nuevoEstado({ goTrue: caido });
    const r = await pedir(estado, peticion({ cuerpo: { accion: "ocultar", chatId: CHAT } }));
    assert.equal(r.status, 503, caido);
    assert.deepEqual(r.cuerpo, { error: "auth" });
    assert.deepEqual(rutas(estado), ["GET /auth/v1/user"]);
    assert.deepEqual(plain(estado.llaves), []);
    assert.deepEqual(estado.sentry, []);
  }
});

test("enviar usa write:<uid>, leer chat-read:<uid>, ocultar write:<uid>; con límite 429 sin tocar la base", async () => {
  const casos: Array<[Record<string, unknown>, [string, string]]> = [
    [enviar("hola"), ["write", `write:${B}`]],
    [{ accion: "leer", chatId: CHAT }, ["chat-read", `chat-read:${B}`]],
    [{ accion: "ocultar", chatId: CHAT }, ["write", `write:${B}`]],
  ];
  for (const [cuerpo, llave] of casos) {
    // La cookie es de A: la llave sale del token, que es de B.
    const libre = nuevoEstado();
    const ok = await pedir(libre, peticion({ cuerpo }));
    assert.equal(ok.status, 200, String(cuerpo.accion));
    assert.deepEqual(plain(libre.llaves), [llave]);

    const limitado = nuevoEstado({ rate: { ok: false, error: "Espera" } });
    const r = await pedir(limitado, peticion({ cuerpo }));
    assert.equal(r.status, 429, String(cuerpo.accion));
    assert.deepEqual(r.cuerpo, { error: "limite" });
    assert.deepEqual(plain(limitado.llaves), [llave]);
    assert.deepEqual(rutas(limitado), ["GET /auth/v1/user"], "con limite no toca la base");
  }
});

test("enviar inserta autor_id del token aunque el cuerpo traiga otro", async () => {
  const estado = nuevoEstado();
  const r = await pedir(estado, peticion({ cuerpo: enviar("hola", { autor_id: C, autorId: C, userId: C, user_id: C }) }));
  assert.equal(r.status, 200);
  assert.deepEqual(r.cuerpo, { ok: true, datos: { id: MENSAJE } });
  assert.deepEqual(rutas(estado), ["GET /auth/v1/user", "POST /rest/v1/messages"]);
  assert.deepEqual(cuerpoDe(estado.peticiones[1]), { chat_id: CHAT, autor_id: B, texto: "hola", attachments: [] });

  // Todo sale con el token de B: ni la anon key sola ni la cookie de A.
  for (const p of estado.peticiones) {
    assert.equal(p.autorizacion, `Bearer ${TOKEN_B}`, p.url.pathname);
    assert.equal(p.apikey, ANON);
    assert.equal(p.cookie, null);
  }

  // El cliente sin estado: el token en Authorization y ninguna sesion guardada.
  assert.equal(estado.clientes.length, 1);
  const cliente = plain(estado.clientes[0]) as { url: string; llave: string; opciones: { auth: unknown; global: { headers: unknown } } };
  assert.equal(cliente.url, SUPABASE);
  assert.equal(cliente.llave, ANON);
  assert.deepEqual(cliente.opciones.auth, { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false });
  assert.deepEqual(cliente.opciones.global.headers, { Authorization: `Bearer ${TOKEN_B}` });
});

test("saneo, 2000 y prefijo iguales que la acción (422)", async () => {
  // prevalidarTexto no es idempotente: "<b> hola </b>" da " hola " y una segunda
  // pasada daria "hola". La ruta le pasa al nucleo el texto crudo, como la accion.
  {
    const estado = nuevoEstado();
    const r = await pedir(estado, peticion({ cuerpo: enviar("<b> hola </b>") }));
    assert.equal(r.status, 200);
    assert.equal(cuerpoDe(estado.peticiones[1]).texto, " hola ");
  }

  // Vacio tras quitar etiquetas, o mas de 2000: 422 antes de Auth, con el texto de la accion.
  for (const texto of ["<b></b>", "   ", "a".repeat(2001), `<p>${"a".repeat(2001)}</p>`]) {
    const estado = nuevoEstado();
    const r = await pedir(estado, peticion({ cuerpo: enviar(texto) }));
    assert.equal(r.status, 422, `largo ${texto.length}`);
    assert.deepEqual(r.cuerpo, { error: "Mensaje inválido" });
    sinTocarNada(estado);
  }

  // 2000 justos, contados despues de quitar etiquetas, pasan.
  for (const texto of ["a".repeat(2000), `<p>${"a".repeat(2000)}</p>`]) {
    const estado = nuevoEstado();
    const r = await pedir(estado, peticion({ cuerpo: enviar(texto) }));
    assert.equal(r.status, 200, `largo ${texto.length}`);
    assert.equal(cuerpoDe(estado.peticiones[1]).texto, "a".repeat(2000));
  }

  // Cada foto vive bajo <chat>/<uid del token>/. La de la cookie (A) o la que
  // diga el cuerpo (C) no sirven.
  for (const autor of [A, C]) {
    const estado = nuevoEstado();
    const r = await pedir(estado, peticion({ cuerpo: enviar("", { adjuntos: [adjunto(autor)], autor_id: autor }) }));
    assert.equal(r.status, 422, autor);
    assert.deepEqual(r.cuerpo, { error: "Adjunto inválido" });
    assert.deepEqual(rutas(estado), ["GET /auth/v1/user"]);
  }
  {
    const estado = nuevoEstado();
    const r = await pedir(estado, peticion({ cuerpo: enviar("", { adjuntos: [adjunto(B)] }) }));
    assert.equal(r.status, 200);
    assert.deepEqual(cuerpoDe(estado.peticiones[1]).attachments, [adjunto(B)]);
  }

  // Mas de 5 fotos: el mismo texto que la accion saca de sendMessageSchema.
  {
    const adjuntos = Array.from({ length: 6 }, (_, i) => adjunto(B, i));
    const esperado = sendMessageSchema.safeParse({ chat_id: CHAT, texto: "", attachments: adjuntos }).error.issues[0].message;
    assert.equal(typeof esperado, "string");
    const estado = nuevoEstado();
    const r = await pedir(estado, peticion({ cuerpo: enviar("", { adjuntos }) }));
    assert.equal(r.status, 422);
    assert.deepEqual(r.cuerpo, { error: esperado });
    assert.deepEqual(rutas(estado), ["GET /auth/v1/user"]);
  }
});

test("enviar pasa inquiryProductId y replyToMessageId al nucleo (atribucion encendida solo en este caso)", async () => {
  // El env es el del estado de cada caso: encender la atribucion aqui no deja
  // nada puesto para los demas, y no hay nada que restaurar.
  const atribucion = { ...ENV, VICINO_BEHAVIOR_ATTRIBUTION_ENABLED: "true" };

  // Una consulta: el nucleo crea el contexto y lo ata al mensaje.
  {
    const estado = nuevoEstado({ env: atribucion });
    const r = await pedir(estado, peticion({ cuerpo: enviar("hola", { inquiryProductId: PUBLICACION }) }));
    assert.equal(r.status, 200);
    assert.deepEqual(rutas(estado), [
      "GET /auth/v1/user",
      "POST /rest/v1/rpc/crear_contexto_consulta_metricas",
      "POST /rest/v1/messages",
    ]);
    assert.deepEqual(cuerpoDe(estado.peticiones[1]), { p_chat_id: CHAT, p_publicacion_id: PUBLICACION });
    assert.deepEqual(cuerpoDe(estado.peticiones[2]), {
      chat_id: CHAT, autor_id: B, texto: "hola", attachments: [], metricas_contexto_id: CONTEXTO,
    });
  }

  // Una respuesta explicita: va en metricas_respuesta_a y no crea contexto.
  {
    const estado = nuevoEstado({ env: atribucion });
    const r = await pedir(estado, peticion({ cuerpo: enviar("hola", { replyToMessageId: RESPUESTA_A }) }));
    assert.equal(r.status, 200);
    assert.deepEqual(rutas(estado), ["GET /auth/v1/user", "POST /rest/v1/messages"]);
    assert.deepEqual(cuerpoDe(estado.peticiones[1]), {
      chat_id: CHAT, autor_id: B, texto: "hola", attachments: [], metricas_respuesta_a: RESPUESTA_A,
    });
  }

  // Con las dos, la respuesta explicita manda y no se crea contexto.
  {
    const estado = nuevoEstado({ env: atribucion });
    const r = await pedir(
      estado,
      peticion({ cuerpo: enviar("hola", { inquiryProductId: PUBLICACION, replyToMessageId: RESPUESTA_A }) }),
    );
    assert.equal(r.status, 200);
    assert.deepEqual(rutas(estado), ["GET /auth/v1/user", "POST /rest/v1/messages"]);
    assert.equal(cuerpoDe(estado.peticiones[1]).metricas_respuesta_a, RESPUESTA_A);
  }

  // Apagada, los dos ids se ignoran.
  {
    const estado = nuevoEstado();
    const r = await pedir(
      estado,
      peticion({ cuerpo: enviar("hola", { inquiryProductId: PUBLICACION, replyToMessageId: RESPUESTA_A }) }),
    );
    assert.equal(r.status, 200);
    assert.deepEqual(rutas(estado), ["GET /auth/v1/user", "POST /rest/v1/messages"]);
    assert.deepEqual(cuerpoDe(estado.peticiones[1]), { chat_id: CHAT, autor_id: B, texto: "hola", attachments: [] });
  }
});

test("enviar guarda la clave del mensaje, para que otro intento no lo duplique", async () => {
  const estado = nuevoEstado();
  const r = await pedir(estado, peticion({ cuerpo: enviar("hola", { clave: RESPUESTA_A }) }));
  assert.equal(r.status, 200);
  assert.deepEqual(cuerpoDe(estado.peticiones[1]), {
    chat_id: CHAT, autor_id: B, texto: "hola", attachments: [], clave_idempotencia: RESPUESTA_A,
  });
});

test("enviar: el error del nucleo sale 422 con el texto de la acción", async () => {
  // Lo que escribe Postgres no sale en la respuesta: va a Sentry.
  const casos: Array<[ErrorPostgrest, string, number]> = [
    [{ status: 403, code: "42501", message: 'new row violates row-level security policy for table "messages"' },
      "No se pudo enviar el mensaje. Intenta de nuevo.", 1],
    [{ status: 400, code: "23514", message: "violates check constraint" }, "El mensaje o sus fotos no son válidos", 0],
  ];
  for (const [errorInsert, texto, reportes] of casos) {
    const estado = nuevoEstado({ errorInsert });
    const r = await pedir(estado, peticion({ cuerpo: enviar("hola") }));
    assert.equal(r.status, 422, errorInsert.code);
    assert.deepEqual(r.cuerpo, { error: texto });
    assert.equal(estado.sentry.length, reportes, errorInsert.code);
  }
});

test("leer: no participante 404; ok 200 con p_user_id del token", async () => {
  for (const chat of [{ comprador_id: A, vendedor_id: C }, null]) {
    const estado = nuevoEstado({ chat });
    const r = await pedir(estado, peticion({ cuerpo: { accion: "leer", chatId: CHAT } }));
    assert.equal(r.status, 404);
    assert.deepEqual(r.cuerpo, { ok: false });
    assert.deepEqual(rutas(estado), ["GET /auth/v1/user", "GET /rest/v1/chats"], "sin la RPC");
  }

  const estado = nuevoEstado({ chat: { comprador_id: A, vendedor_id: B } });
  const r = await pedir(estado, peticion({ cuerpo: { accion: "leer", chatId: CHAT } }));
  assert.equal(r.status, 200);
  assert.deepEqual(r.cuerpo, { ok: true });
  assert.deepEqual(rutas(estado), ["GET /auth/v1/user", "GET /rest/v1/chats", "POST /rest/v1/rpc/mark_messages_as_read"]);
  assert.deepEqual(cuerpoDe(estado.peticiones[2]), { p_chat_id: CHAT, p_user_id: B });
});

test("ocultar solo cambia su lado", async () => {
  const lados: Array<[Chat, string]> = [
    [{ comprador_id: A, vendedor_id: B }, "vendedor"],
    [{ comprador_id: B, vendedor_id: A }, "comprador"],
  ];
  for (const [chat, lado] of lados) {
    // La cookie es de A, que tambien esta en el chat: su lado no se toca.
    const estado = nuevoEstado({ chat });
    const r = await pedir(estado, peticion({ cuerpo: { accion: "ocultar", chatId: CHAT } }));
    assert.equal(r.status, 200, lado);
    assert.deepEqual(r.cuerpo, { ok: true });
    assert.deepEqual(rutas(estado), ["GET /auth/v1/user", "GET /rest/v1/chats", "PATCH /rest/v1/chats"]);
    const cambio = estado.peticiones[2];
    assert.equal(cambio?.url.searchParams.get("id"), `eq.${CHAT}`);
    const cuerpo = cuerpoDe(cambio);
    assert.deepEqual(Object.keys(cuerpo).sort(), [`deleted_at_${lado}`, `no_leidos_${lado}`, `oculto_para_${lado}`]);
    assert.deepEqual([cuerpo[`oculto_para_${lado}`], cuerpo[`no_leidos_${lado}`]], [true, 0]);
  }

  // Sin ser parte del chat, o sin chat: 422 con el texto de la accion y sin PATCH.
  const ajenos: Array<[Chat | null, string]> = [
    [{ comprador_id: A, vendedor_id: C }, "Sin permiso"],
    [null, "Chat no encontrado"],
  ];
  for (const [chat, texto] of ajenos) {
    const estado = nuevoEstado({ chat });
    const r = await pedir(estado, peticion({ cuerpo: { accion: "ocultar", chatId: CHAT } }));
    assert.equal(r.status, 422, texto);
    assert.deepEqual(r.cuerpo, { error: texto });
    assert.deepEqual(rutas(estado), ["GET /auth/v1/user", "GET /rest/v1/chats"]);
  }
});

test("si algo lanza, 503 servicio y Sentry solo con la ruta y la acción", async () => {
  const casos: Array<[string, Ajustes, Record<string, unknown>, string[]]> = [
    ["el rate limit lanza", { rateLanza: true }, enviar("hola"), ["GET /auth/v1/user"]],
    ["falta la URL de Supabase", { env: { ...ENV, NEXT_PUBLIC_SUPABASE_URL: undefined } }, { accion: "leer", chatId: CHAT }, []],
  ];
  for (const [nombre, ajustes, cuerpo, esperadas] of casos) {
    const estado = nuevoEstado(ajustes);
    const r = await pedir(estado, peticion({ cuerpo }));
    assert.equal(r.status, 503, nombre);
    assert.deepEqual(r.cuerpo, { error: "servicio" });
    assert.equal(r.respuesta.headers.get("cache-control"), "no-store");
    assert.deepEqual(rutas(estado), esperadas);
    assert.equal(estado.sentry.length, 1, nombre);
    assert.deepEqual(plain(estado.sentry[0]?.contexto), { tags: { ruta: "chat-como", accion: cuerpo.accion } });
    assert.ok(!JSON.stringify(plain(estado.sentry)).includes(TOKEN_B));
  }
});

interface Escenario {
  nombre: string;
  status: number;
  token: string;
  ajustes?: Ajustes;
  opciones?: OpcionesPeticion;
}

const ESCENARIOS: readonly Escenario[] = [
  { nombre: "interruptor apagado", status: 404, token: TOKEN_B, ajustes: { env: { ...ENV, NEXT_PUBLIC_VICINO_BANDEJA_UNIFICADA: undefined } } },
  { nombre: "origen ajeno", status: 403, token: TOKEN_B, opciones: { origen: "https://ajeno.invalid" } },
  { nombre: "sin token", status: 401, token: TOKEN_B, opciones: { autorizacion: null } },
  { nombre: "cuerpo roto", status: 400, token: TOKEN_B, opciones: { crudo: "{roto" } },
  { nombre: "texto vacio", status: 422, token: TOKEN_B, opciones: { cuerpo: enviar("<b></b>") } },
  { nombre: "token vencido", status: 401, token: TOKEN_VENCIDO, opciones: { autorizacion: `Bearer ${TOKEN_VENCIDO}` } },
  { nombre: "auth caido", status: 503, token: TOKEN_B, ajustes: { goTrue: "503" } },
  { nombre: "limite", status: 429, token: TOKEN_B, ajustes: { rate: { ok: false, error: "Espera" } } },
  { nombre: "enviar", status: 200, token: TOKEN_B, opciones: { cuerpo: enviar("hola") } },
  { nombre: "enviar con adjunto ajeno", status: 422, token: TOKEN_B, opciones: { cuerpo: enviar("", { adjuntos: [adjunto(A)] }) } },
  { nombre: "leer", status: 200, token: TOKEN_B },
  { nombre: "leer sin ser parte", status: 404, token: TOKEN_B, ajustes: { chat: { comprador_id: A, vendedor_id: C } } },
  { nombre: "ocultar", status: 200, token: TOKEN_B, opciones: { cuerpo: { accion: "ocultar", chatId: CHAT } } },
  { nombre: "ocultar sin permiso", status: 422, token: TOKEN_B, ajustes: { chat: { comprador_id: A, vendedor_id: C } }, opciones: { cuerpo: { accion: "ocultar", chatId: CHAT } } },
  { nombre: "algo lanza", status: 503, token: TOKEN_B, ajustes: { rateLanza: true } },
];

interface Corrida {
  escenario: Escenario;
  estado: Estado;
  respuesta: Response;
}

let corridas: Promise<Corrida[]> | undefined;

/** Cada escenario corre una sola vez; las tres pruebas de abajo miran lo mismo. */
function correrEscenarios(): Promise<Corrida[]> {
  corridas ??= (async () => {
    const hechas: Corrida[] = [];
    for (const escenario of ESCENARIOS) {
      const estado = nuevoEstado(escenario.ajustes);
      const { status, respuesta } = await pedir(estado, peticion(escenario.opciones));
      assert.equal(status, escenario.status, escenario.nombre);
      hechas.push({ escenario, estado, respuesta });
    }
    return hechas;
  })();
  return corridas;
}

test("ninguna respuesta pone Set-Cookie ni llama a revalidatePath", async () => {
  for (const { escenario, estado, respuesta } of await correrEscenarios()) {
    assert.equal(respuesta.headers.get("set-cookie"), null, escenario.nombre);
    assert.deepEqual(respuesta.headers.getSetCookie(), [], escenario.nombre);
    assert.deepEqual(plain(estado.revalidadas), [], escenario.nombre);
  }
});

test("nada usa la cookie: el doble de @/lib/supabase/server no se llama", async () => {
  for (const { escenario, estado } of await correrEscenarios()) {
    assert.deepEqual(estado.cookieUsada, [], escenario.nombre);
    for (const p of estado.peticiones) {
      assert.equal(p.cookie, null, `${escenario.nombre}: ${p.url.pathname}`);
      // Nunca anonimo: cada peticion sale con el token que trajo la peticion.
      assert.equal(p.autorizacion, `Bearer ${escenario.token}`, `${escenario.nombre}: ${p.url.pathname}`);
    }
  }
});

test("todas las respuestas llevan no-store", async () => {
  for (const { escenario, respuesta } of await correrEscenarios()) {
    assert.equal(respuesta.headers.get("cache-control"), "no-store", escenario.nombre);
  }
});
