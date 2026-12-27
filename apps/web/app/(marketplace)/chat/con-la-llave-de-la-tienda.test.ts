/**
 * Contestar en una cuenta que conecto el vendedor, en las tres redes. Aqui corre el codigo
 * de verdad desde la accion hasta la peticion: solo son fingidos Meta, la base y Sentry.
 */
import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import { inspect } from "node:util";
import { cargarReal, espia, sentryEspia } from "../../../lib/pruebas/cargar-real";
import type { RedConLlave } from "../../../lib/redes/cofre";
import {
  CODIGO_CUENTA_PERSONAL,
  CODIGO_HAY_QUE_RECONECTAR,
  CODIGO_LLAVE_EN_DUDA,
  CODIGO_MENSAJES_APAGADOS,
  MENSAJE_SIN_CONFIRMAR,
} from "../../../lib/whatsapp/presentacion";

type Cofre = typeof import("../../../lib/redes/cofre");
type Redes = typeof import("./redes/actions");
type WhatsApp = typeof import("./whatsapp/actions");

const REDES = ["instagram", "messenger", "whatsapp"] as const;
const NOMBRE = { instagram: "Instagram", messenger: "Messenger", whatsapp: "WhatsApp" };
const ANA = randomUUID();
const CONV = randomUUID();
const MENSAJE = randomUUID();
const CUENTA = randomUUID();
const FILA = randomUUID();
const PAGINA = "100200300400500";
const NUMERO = "123456789012345";
const CONTACTO = "8000000000000001";
const CLIENTE = "5215512345678";
const WAMID = "wamid.HBgLNTIxNTUxMjM0NTY3OBUCABIYFjNFQjBDMUM3NkY4NkNBNjhBQjQ4RjMA";
const GENERICO = "No se pudo enviar el mensaje. Intenta de nuevo en un momento.";

/** De mentira y hechos al correr la prueba, con la forma de los de Meta. */
const nuevaLlave = () => `EAAfalsa${randomBytes(24).toString("hex")}`;
const LLAVE = nuevaLlave();
const TOKEN_DE_SU_PAGINA = nuevaLlave();
const TOKEN_DE_VICINO = nuevaLlave();
const APP_SECRET = randomBytes(16).toString("hex");
const CLAVE_MAESTRA = randomBytes(32).toString("base64");

type Fallo = { code: string; message: string };
type RespuestaDeMeta = { status?: number; json?: unknown } | Error;
interface PeticionAMeta {
  metodo: string | undefined;
  url: string;
  bearer: string;
  cuerpo: unknown;
}

interface Opciones {
  /** Lo que cambia en la fila de la cuenta; null: no hay ninguna que leer. */
  cuenta?: Record<string, unknown> | null;
  falloAlLeerLaCuenta?: Fallo;
  sinLlave?: boolean;
  falloAlPedirLaLlave?: Fallo;
  /** La base dice que la llave rechazada ya no era la de la cuenta. */
  yaTieneOtra?: boolean;
  preparado?: Record<string, unknown>;
  falloAlPreparar?: Fallo;
  /** Lo que contesta Meta, en orden. Al acabarse, todo le parece bien. */
  meta?: RespuestaDeMeta[];
  env?: Record<string, string | undefined>;
}

const CAIDA: Fallo = { code: "57P01", message: "caida" };
const errorDeMeta = (status: number, code: number, message = `(#${code}) sintetico`): RespuestaDeMeta => ({ status, json: { error: { message, code } } });
const RECHAZADA = () => errorDeMeta(401, 190);
const sinTiempo = () => Object.assign(new Error("x"), { name: "TimeoutError" });

function ponerEntorno(cambios: Record<string, string | undefined> = {}): void {
  const env: Record<string, string | undefined> = {
    NEXT_PUBLIC_VICINO_BANDEJA_META: "1",
    NEXT_PUBLIC_VICINO_BANDEJA_WHATSAPP: "1",
    REDES_LLAVE_MAESTRA_1: CLAVE_MAESTRA,
    REDES_LLAVE_MAESTRA_ACTIVA: "1",
    WHATSAPP_APP_SECRET: APP_SECRET,
    WHATSAPP_ACCESS_TOKEN: TOKEN_DE_VICINO,
    META_ACCESS_TOKEN: undefined,
    META_APP_SECRET: undefined,
    ...cambios,
  };
  for (const [variable, valor] of Object.entries(env)) {
    if (valor === undefined) delete process.env[variable];
    else process.env[variable] = valor;
  }
}

/** Ana contesta en una cuenta que conecto ella. `pasos` guarda, en orden, todo lo que se pidio a la base y a Meta. */
async function deAna(red: RedConLlave, o: Opciones = {}) {
  ponerEntorno();
  const cofre = await cargarReal<Cofre>("lib/redes/cofre.ts");
  let guardada: Record<string, unknown> | null = o.sinLlave
    ? null
    : { llave_id: FILA, llave_cifrada: cofre.cifrarLlave(new cofre.Llave(LLAVE), { fila: FILA, tienda: ANA, red }), vence_at: null };
  ponerEntorno(o.env);

  const esWhatsApp = red === "whatsapp";
  const pasos: string[] = [];
  const rpc: Array<[string, Record<string, unknown>]> = [];
  const deServicio: Array<[string, Record<string, unknown>]> = [];
  const meta: PeticionAMeta[] = [];
  const despues: Array<() => Promise<void>> = [];
  const sentry = sentryEspia();
  const revalidadas = espia<[string]>();
  const respuestas = [...(o.meta ?? [])];

  const destino = esWhatsApp
    ? { phone_number_id: NUMERO, wa_id: CLIENTE, bsuid: null }
    : { plataforma: red, pagina_id: PAGINA, contacto_id: CONTACTO };
  const deSesion: Record<string, { data: unknown; error: Fallo | null }> = {
    preparar: o.falloAlPreparar
      ? { data: null, error: o.falloAlPreparar }
      : { data: { ...destino, mensaje_id: MENSAJE, texto: "Hola", ...o.preparado }, error: null },
    cerrar: { data: true, error: null },
    marcar: { data: esWhatsApp ? WAMID : { ...destino, ...o.preparado }, error: null },
  };
  const cuenta = { id: CUENTA, negocio_id: ANA, origen: "vendedor", conexion: "bien", ...(esWhatsApp ? { phone_number_id: NUMERO } : { plataforma: red, pagina_id: PAGINA }), ...o.cuenta };

  const stubs = {
    "@/lib/supabase/server": {
      createClient: async () => ({
        auth: { getUser: async () => ({ data: { user: { id: ANA } } }) },
        rpc: async (nombre: string, args: Record<string, unknown>) => {
          pasos.push(nombre);
          rpc.push([nombre, args]);
          return deSesion[nombre.split("_")[0] ?? ""];
        },
        from: (tabla: string) => ({
          select: () => ({
            eq: (columna: string, valor: string) => ({
              maybeSingle: async () => {
                pasos.push("lee la cuenta");
                assert.deepEqual([tabla, columna, valor], esWhatsApp ? ["canales_whatsapp", "negocio_id", ANA] : ["conversaciones_meta", "id", CONV]);
                if (o.falloAlLeerLaCuenta) return { data: null, error: o.falloAlLeerLaCuenta };
                if (o.cuenta === null) return { data: null, error: null };
                return { data: esWhatsApp ? cuenta : { canales_meta: cuenta }, error: null };
              },
            }),
          }),
        }),
      }),
    },
    "@/lib/supabase/admin": {
      createAdminClient: () => ({
        rpc: async (nombre: string, args: Record<string, unknown>) => {
          pasos.push(nombre);
          deServicio.push([nombre, args]);
          if (nombre === "anotar_conexion_de_red") {
            const era = !o.yaTieneOtra && guardada !== null;
            if (era) guardada = null;
            return { data: era, error: null };
          }
          if (o.falloAlPedirLaLlave) return { data: null, error: o.falloAlPedirLaLlave };
          const suya = args.p_red === red && args.p_canal_id === CUENTA && args.p_negocio_id === ANA;
          return { data: suya ? guardada : null, error: null };
        },
      }),
    },
    "@/lib/rate-limit": { metaEnvioRateLimit: null, whatsappEnvioRateLimit: null, readHeavyRateLimit: null, enforce: async () => ({ ok: true }) },
    "next/server": { after: (f: () => Promise<void>) => void despues.push(f) },
    "next/cache": { revalidatePath: revalidadas },
    "@sentry/nextjs": sentry,
  };
  const globales = {
    fetch: async (url: string, init: RequestInit) => {
      const esElToken = url.includes("fields=access_token");
      pasos.push(esElToken ? "Meta: token de la pagina" : "Meta: mensaje");
      const cabeceras = init.headers as Record<string, string>;
      meta.push({ metodo: init.method, url, bearer: (cabeceras.Authorization ?? "").replace("Bearer ", ""), cuerpo: typeof init.body === "string" ? JSON.parse(init.body) : undefined });
      const bien = esElToken
        ? { access_token: TOKEN_DE_SU_PAGINA, id: PAGINA }
        : { messages: [{ id: WAMID }], message_id: "m_AbC-123456" };
      const r = respuestas.shift() ?? { json: bien };
      if (r instanceof Error) throw r;
      return new Response(JSON.stringify(r.json ?? bien), { status: r.status ?? 200 });
    },
  };

  const archivo = `app/(marketplace)/chat/${esWhatsApp ? "whatsapp" : "redes"}/actions.ts`;
  const acciones = await cargarReal<Redes & WhatsApp>(archivo, { stubs, globales });
  const responder = () => (esWhatsApp ? acciones.responderWhatsApp : acciones.responderRedes)({ conversacionId: CONV, texto: "Hola" });
  const marcarLeida = async () => {
    const r = await (esWhatsApp ? acciones.marcarLeidaWhatsApp : acciones.marcarLeidaRedes)({ conversacionId: CONV });
    for (const f of despues) await f();
    return r;
  };
  const avisos = () => [...sentry.captureMessage.llamadas, ...sentry.captureException.llamadas];
  const cierre = () => rpc.find(([nombre]) => nombre.startsWith("cerrar"))?.[1];
  const rechazos = () => deServicio.filter(([nombre]) => nombre === "anotar_conexion_de_red").map(([, args]) => args);
  return { responder, marcarLeida, pasos, rpc, deServicio, meta, avisos, cierre, rechazos, revalidadas };
}

const PREPARAR = { instagram: "preparar_envio_meta", messenger: "preparar_envio_meta", whatsapp: "preparar_envio_whatsapp" };
const CERRAR = { instagram: "cerrar_envio_meta", messenger: "cerrar_envio_meta", whatsapp: "cerrar_envio_whatsapp" };
const prueba = (valor: string) => createHmac("sha256", APP_SECRET).update(valor).digest("hex");
/** Solo Messenger tiene pagina: al Instagram y al WhatsApp de una tienda se les habla con su llave. */
const PRIMERO_EL_TOKEN = { instagram: [], messenger: ["Meta: token de la pagina"], whatsapp: [] };

/** Cada peticion lleva una llave de la tienda, con su prueba, y nunca la de VICINO. */
function comprobarLlaves(meta: PeticionAMeta[]): void {
  for (const { url, bearer } of meta) {
    assert.ok([LLAVE, TOKEN_DE_SU_PAGINA].includes(bearer), "solo la llave de la tienda o el token de su pagina");
    assert.equal(new URL(url).searchParams.get("appsecret_proof"), prueba(bearer));
  }
}

test("su llave se pide antes de preparar el envio, y con ella se contesta", async () => {
  for (const red of REDES) {
    const f = await deAna(red);
    assert.deepEqual(await f.responder(), { ok: true, mensajeId: MENSAJE }, red);
    assert.deepEqual(f.pasos, ["lee la cuenta", "leer_llave_de_red", PREPARAR[red], ...PRIMERO_EL_TOKEN[red], "Meta: mensaje", CERRAR[red]]);
    assert.deepEqual(f.deServicio, [["leer_llave_de_red", { p_red: red, p_canal_id: CUENTA, p_negocio_id: ANA }]]);
    comprobarLlaves(f.meta);
    assert.equal(f.meta.at(-1)?.bearer, red === "messenger" ? TOKEN_DE_SU_PAGINA : LLAVE);
    assert.deepEqual(f.avisos(), []);
  }
});

test("en su Instagram el mensaje sale por la cuenta, sin pasar por ninguna pagina", async () => {
  const f = await deAna("instagram");
  assert.deepEqual(await f.responder(), { ok: true, mensajeId: MENSAJE });
  const [{ metodo, url, cuerpo }] = f.meta as [PeticionAMeta];
  assert.deepEqual([metodo, new URL(url).pathname, cuerpo], ["POST", `/v27.0/${PAGINA}/messages`, { recipient: { id: CONTACTO }, message: { text: "Hola" } }]);
  assert.equal(f.meta.length, 1);
});

test("si su Instagram tiene los mensajes apagados o ya es personal, lee que hacer y queda anotado para Mis redes, sin avisar al equipo", async () => {
  for (const [queja, codigo, dice, anotado] of [
    [errorDeMeta(403, 200, "(#200) The account owner has disabled access to Instagram Direct Messaging Outside of Instagram App."), CODIGO_MENSAJES_APAGADOS,
      "Instagram tiene apagado el acceso a mensajes de tu cuenta. En Mis redes te decimos cómo prenderlo.", "mensajes_apagados"],
    [errorDeMeta(403, 10, "(#10) Access is denied because the instagram account type is not business or creator."), CODIGO_CUENTA_PERSONAL,
      "Tu Instagram es personal. Cámbialo a cuenta profesional en su app y luego entra a Mis redes.", "reconectar"],
  ] as const) {
    const f = await deAna("instagram", { meta: [queja] });
    assert.deepEqual(await f.responder(), { ok: false, error: dice });
    assert.deepEqual([f.cierre()?.p_error_codigo, f.meta.length, f.avisos()], [codigo, 1, []]);
    assert.deepEqual(f.rechazos(), [{ p_llave_id: FILA, p_conexion: anotado }]);

    // En su Messenger, con las mismas palabras, no se anota nada y la llave se queda.
    const messenger = await deAna("messenger", { meta: [{}, queja] });
    assert.deepEqual(await messenger.responder(), { ok: false, error: "VICINO no tiene permiso para contestar en tu cuenta de Messenger. Avisa al equipo de VICINO." });
    assert.deepEqual([messenger.rechazos(), messenger.meta.length], [[], 2]);

    // En una del equipo es como siempre: el codigo de Meta, y el equipo se entera.
    const delEquipo = await deAna("instagram", { cuenta: { origen: "equipo" }, meta: [{}, queja] });
    assert.deepEqual(await delEquipo.responder(), { ok: false, error: "VICINO no tiene permiso para contestar en tu cuenta de Instagram. Avisa al equipo de VICINO." });
    assert.deepEqual([[10, 200].includes(Number(delEquipo.cierre()?.p_error_codigo)), delEquipo.avisos().length, delEquipo.deServicio], [true, 1, []]);
  }
});

test("contesta con la suya aunque VICINO no tenga token", async () => {
  for (const red of REDES) {
    const f = await deAna(red, { env: { WHATSAPP_ACCESS_TOKEN: undefined } });
    assert.deepEqual(await f.responder(), { ok: true, mensajeId: MENSAJE }, red);
    comprobarLlaves(f.meta);
  }
});

test("en una cuenta del equipo no se pide ninguna llave: se contesta con el token de VICINO, a la cuenta que diga la base al preparar", async () => {
  for (const red of REDES) {
    const [otra, preparado] = red === "whatsapp" ? ["123456789012777", { phone_number_id: "123456789012777" }] : ["100200300400777", { pagina_id: "100200300400777" }];
    const f = await deAna(red, { cuenta: { origen: "equipo" }, preparado });
    assert.deepEqual(await f.responder(), { ok: true, mensajeId: MENSAJE }, red);
    assert.deepEqual([f.deServicio, f.avisos()], [[], []], red);
    assert.deepEqual(f.meta.map(({ bearer }) => bearer), [TOKEN_DE_VICINO, ...(red === "whatsapp" ? [] : [TOKEN_DE_SU_PAGINA])]);
    for (const { url } of f.meta) assert.ok(url.includes(`/${otra}`) && !url.includes("appsecret_proof"), url);
  }
});

test("sin llave no se prepara nada, no se le pide nada a Meta y la persona lee por que", async () => {
  for (const red of REDES) {
    const reconectar = `Tu ${NOMBRE[red]} dejó de funcionar en VICINO. En Mis redes te decimos qué hacer.`;
    const casos: Array<[string, Opciones, string | RegExp, number]> = [
      ["ya no hay llave", { sinLlave: true }, reconectar, 0],
      ["la base no contesta", { falloAlPedirLaLlave: CAIDA }, GENERICO, 1],
      ["falta el App Secret", { env: { WHATSAPP_APP_SECRET: undefined } }, /no está configurado en el servidor/, 1],
      ["falta la clave maestra", { env: { REDES_LLAVE_MAESTRA_1: undefined } }, /no está configurado en el servidor/, 1],
      ["la llave no abre", { env: { REDES_LLAVE_MAESTRA_1: randomBytes(32).toString("base64") } }, /error interno de VICINO/, 1],
      ["no se pudo leer la cuenta", { falloAlLeerLaCuenta: CAIDA }, GENERICO, 1],
      ["la cuenta no se sabe de quien es", { cuenta: { origen: "otro" }, sinLlave: true }, reconectar, 0],
    ];
    for (const [nombre, opciones, texto, avisos] of casos) {
      const f = await deAna(red, opciones);
      const r = await f.responder();
      assert.ok(!r.ok, nombre);
      if (typeof texto === "string") assert.equal(r.error, texto, nombre);
      else assert.match(r.error, texto, nombre);
      assert.deepEqual([f.rpc, f.meta, f.rechazos(), f.avisos().length], [[], [], [], avisos], `${red}: ${nombre}`);
    }
  }
});

test("la conversacion de otra tienda no se encuentra, y no sale nada", async () => {
  for (const red of REDES) {
    const f = await deAna(red, { cuenta: null });
    assert.deepEqual(await f.responder(), { ok: false, error: "No se encontró la conversación." });
    assert.deepEqual([f.deServicio, f.rpc, f.meta, f.avisos()], [[], [], [], []], red);
  }
  // En WhatsApp la cuenta es la suya y quien lo dice es la base, al preparar.
  const f = await deAna("whatsapp", { falloAlPreparar: { code: "P0002", message: "No se encontró la conversación." } });
  assert.deepEqual(await f.responder(), { ok: false, error: "No se encontró la conversación." });
  assert.deepEqual([f.meta, f.avisos()], [[], []]);
});

test("si la cuenta ya es otra al preparar el envio, con esa llave no sale nada", async () => {
  for (const [red, preparado] of [
    ["instagram", { pagina_id: "100200300400777" }],
    ["instagram", { plataforma: "messenger" }],
    ["messenger", { pagina_id: "100200300400777" }],
    ["whatsapp", { phone_number_id: "123456789012777" }],
  ] as const) {
    const f = await deAna(red, { preparado });
    const r = await f.responder();
    assert.ok(!r.ok);
    assert.match(r.error, /no reconoció tu conexión esta vez\. Intenta de nuevo en un momento\.$/);
    assert.deepEqual([f.meta, f.rechazos()], [[], []], red);
    assert.equal(f.cierre()?.p_error_codigo, CODIGO_LLAVE_EN_DUDA);
    assert.equal(f.revalidadas.llamadas.length, 2);

    const lectura = await deAna(red, { preparado });
    assert.deepEqual(await lectura.marcarLeida(), { ok: true });
    if (red !== "whatsapp") assert.deepEqual(lectura.meta, []);
  }
});

test("si Meta rechaza la llave dos veces, se anota una vez, y la siguiente respuesta ya no se prepara", async () => {
  for (const red of REDES) {
    const f = await deAna(red, { meta: [RECHAZADA(), RECHAZADA()] });
    const reconectar = { ok: false, error: `Tu ${NOMBRE[red]} dejó de funcionar en VICINO. En Mis redes te decimos qué hacer.` };
    assert.deepEqual(await f.responder(), reconectar);
    assert.deepEqual(f.rechazos(), [{ p_llave_id: FILA, p_conexion: "reconectar" }]);
    assert.deepEqual([f.meta.length, f.cierre()?.p_error_codigo], [2, CODIGO_HAY_QUE_RECONECTAR]);
    assert.deepEqual(f.avisos(), [], "lo arregla el vendedor, no el equipo");

    f.rpc.length = 0;
    assert.deepEqual(await f.responder(), reconectar);
    assert.deepEqual([f.rpc, f.meta.length, f.rechazos().length], [[], 2, 1], red);
  }
});

test("si mientras tanto el vendedor ya volvio a conectar, la llave nueva se queda y se le pide intentar otra vez", async () => {
  for (const red of REDES) {
    const f = await deAna(red, { meta: [RECHAZADA(), RECHAZADA()], yaTieneOtra: true });
    assert.deepEqual(await f.responder(), { ok: false, error: `${NOMBRE[red]} no reconoció tu conexión esta vez. Intenta de nuevo en un momento.` });
    assert.equal(f.cierre()?.p_error_codigo, CODIGO_LLAVE_EN_DUDA);
    assert.deepEqual(await f.responder(), { ok: true, mensajeId: MENSAJE });
  }
});

test("un rechazo suelto no la da por perdida, y lo que quiza salio no se repite", async () => {
  for (const red of REDES) {
    const elToken: RespuestaDeMeta[] = red === "messenger" ? [{}] : [];
    const suelto = await deAna(red, { meta: [...elToken, RECHAZADA()] });
    assert.deepEqual(await suelto.responder(), { ok: true, mensajeId: MENSAJE });
    assert.equal(suelto.meta.length, elToken.length + 2);
    assert.deepEqual(suelto.rechazos(), []);

    for (const quizaSalio of [errorDeMeta(500, 2), sinTiempo(), new TypeError("fetch failed")]) {
      const f = await deAna(red, { meta: [...elToken, quizaSalio] });
      assert.deepEqual(await f.responder(), { ok: false, error: MENSAJE_SIN_CONFIRMAR });
      assert.deepEqual([f.meta.length, f.rechazos(), f.cierre()], [elToken.length + 1, [], undefined], red);
    }
  }
});

test("marcar leida va con la llave de la tienda; sin llave no se le dice nada a Meta", async () => {
  for (const red of REDES) {
    const f = await deAna(red);
    assert.deepEqual(await f.marcarLeida(), { ok: true });
    comprobarLlaves(f.meta);
    assert.equal(f.meta.length, PRIMERO_EL_TOKEN[red].length + 1);

    for (const sinPoder of [{ sinLlave: true }, { cuenta: null }]) {
      const callada = await deAna(red, sinPoder);
      assert.deepEqual(await callada.marcarLeida(), { ok: true });
      assert.deepEqual([callada.meta, callada.avisos()], [[], []], red);
    }

    const rechazada = await deAna(red, { meta: [RECHAZADA(), RECHAZADA()] });
    assert.deepEqual(await rechazada.marcarLeida(), { ok: true });
    // En un Instagram sin pagina, Meta no dice que esa llave valga para el visto: ahi no la pierde.
    assert.deepEqual([rechazada.rechazos().length, rechazada.avisos()], [red === "instagram" ? 0 : 1, []], red);
  }
});

test("la llave no aparece en lo que recibe el navegador, ni en la base, en Sentry o en una direccion", async () => {
  const quejas = (valor: string) => [errorDeMeta(401, 190, `Malformed access token ${valor}`), errorDeMeta(400, 100, `Invalid ${valor.slice(5, 30)}`)];
  for (const red of REDES) {
    const casos: RespuestaDeMeta[][] = [
      [],
      ...quejas(LLAVE).map((queja) => [queja, queja]),
      ...(red === "messenger" ? quejas(TOKEN_DE_SU_PAGINA).map((queja) => [{}, queja, queja]) : []),
      [new TypeError(`fetch failed ${LLAVE}`)],
    ];
    for (const meta of casos) {
      const f = await deAna(red, { meta });
      const resultados = [await f.responder(), await f.marcarLeida()];
      assert.ok(f.meta.length > 0);
      const salidas = [resultados, f.avisos(), f.rpc, f.deServicio, f.revalidadas.llamadas, f.meta.map(({ url, cuerpo }) => [url, cuerpo])];
      const impreso = `${inspect(salidas, { depth: 12, showHidden: true })} ${JSON.stringify(salidas)}`;
      for (const secreto of [LLAVE, TOKEN_DE_SU_PAGINA, TOKEN_DE_VICINO, APP_SECRET])
        for (let i = 0; i + 10 <= secreto.length; i++) assert.ok(!impreso.includes(secreto.slice(i, i + 10)), red);
    }
  }
});

test("en una que su tienda solto no se contesta, y no se confunde con un fallo de la conexion", async () => {
  for (const red of REDES) {
    const suelta = await deAna(red, { cuenta: { conexion: "desconectada" }, sinLlave: true });
    assert.deepEqual(await suelta.responder(), { ok: false, error: `Tu ${NOMBRE[red]} ya no está conectado a VICINO. Puedes leer esta conversación, pero no contestarla aquí.` });
    assert.deepEqual([suelta.pasos, suelta.avisos()], [["lee la cuenta"], []], "ni se pide la llave ni se prepara nada");

    const conFallo = await deAna(red, { cuenta: { conexion: "reconectar" }, sinLlave: true });
    assert.deepEqual(await conFallo.responder(), { ok: false, error: `Tu ${NOMBRE[red]} dejó de funcionar en VICINO. En Mis redes te decimos qué hacer.` });

    const leida = await deAna(red, { cuenta: { conexion: "desconectada" }, sinLlave: true });
    assert.deepEqual([await leida.marcarLeida(), leida.meta, leida.avisos()], [{ ok: true }, [], []], "leerla si se puede");
  }
});
