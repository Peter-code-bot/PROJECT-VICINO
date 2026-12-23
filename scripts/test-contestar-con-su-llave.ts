// PostgreSQL en WASM, sin red, cuentas ni llaves reales: el Meta de aqui es fingido.
//
// Contestar con la llave de cada tienda, de punta a punta: las acciones del chat (apps/web) sobre la base de «Mis redes»
// (20261228000000). Que cada mensaje salga con la llave de su tienda, que la de una no sirva en la cuenta de otra, que la
// que Meta rechaza dos veces se tire, y que lo que conecto el equipo se conteste igual con la migracion y sin ella.
//
//   pnpm exec tsx scripts/test-contestar-con-su-llave.ts
import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { cargarReal, sentryEspia } from "../apps/web/lib/pruebas/cargar-real";
import { aplicar } from "./lib/pglite-moderacion";
import {
  ADMIN, MIGRACION, cargarCofre, como, crearBaseDeRedes, entorno, idDeMeta, llamar, nuevaLlave, nuevaTienda, pagina, pasosEn, telefono,
  type Cuenta, type ErrorDeLaBase, type Fila, type Red,
} from "./lib/pglite-redes";

type Acciones = typeof import("../apps/web/app/(marketplace)/chat/redes/actions") &
  typeof import("../apps/web/app/(marketplace)/chat/whatsapp/actions");
interface Peticion { ruta: string; bearer: string; prueba: string | null }
interface Lugar { tienda: string; red: Red; canal: string; conversacion: string }

const NOMBRE = { instagram: "Instagram", messenger: "Messenger", whatsapp: "WhatsApp" };
const REDES = ["instagram", "messenger", "whatsapp"] as const;
const TOKEN_DE_VICINO = nuevaLlave();
const APP_SECRET = randomBytes(16).toString("hex");
const NO_ESTA = { resultado: { ok: false, error: "No se encontró la conversación." }, pedidas: [], avisos: [] };
const reconectar = (red: Red) => ({ ok: false, error: `Hay que volver a conectar tu ${NOMBRE[red]}. Hazlo en Mis redes.` });
const pruebaDe = (llave: string) => createHmac("sha256", APP_SECRET).update(llave).digest("hex");

let db: PGlite;
let r: ReturnType<typeof pasosEn>;

// --- Meta ---

const pedidas: Peticion[] = [];
/** Las llaves que Meta ya no acepta. */
const revocadas = new Set<string>();
/** El token de la pagina, que Meta da a cambio de la llave. */
const deSuPagina = (llave: string) => createHash("sha256").update(llave).digest("hex");

async function meta(direccion: string, init: RequestInit): Promise<Response> {
  const { pathname, searchParams } = new URL(direccion);
  const bearer = new Headers(init.headers).get("authorization")?.replace("Bearer ", "") ?? "";
  pedidas.push({ ruta: pathname, bearer, prueba: searchParams.get("appsecret_proof") });
  if (revocadas.has(bearer)) return Response.json({ error: { message: "sintetico", code: 190 } }, { status: 401 });
  if (searchParams.get("fields") === "access_token") return Response.json({ access_token: deSuPagina(bearer) });
  return Response.json({ messages: [{ id: `wamid.${randomUUID()}` }], message_id: `m_${randomUUID()}` });
}

// --- La base, como la ven las acciones ---

/** supabase-js no lanza el error de la base: lo devuelve. */
const comoSupabase = (pedido: Promise<unknown>) => pedido.then(
  (data) => ({ data, error: null }),
  ({ code, message }: ErrorDeLaBase) => ({ data: null, error: { code, message } }),
);
/** Las dos lecturas de la cuenta, como las contesta PostgREST. */
const LECTURAS: Record<string, string> = {
  "canales_whatsapp * negocio_id": "select to_jsonb(c) as fila from public.canales_whatsapp c where c.negocio_id = $1",
  "conversaciones_meta canales_meta(*) id": `select jsonb_build_object('canales_meta', to_jsonb(c)) as fila
    from public.conversaciones_meta v left join public.canales_meta c on c.id = v.canal_id where v.id = $1`,
};
const sesionDe = (tienda: string, antesDePreparar: () => Promise<unknown>) => ({
  auth: { getUser: async () => ({ data: { user: { id: tienda } } }) },
  rpc: async (funcion: string, argumentos: Fila) => {
    if (funcion.startsWith("preparar")) await antesDePreparar();
    return comoSupabase(llamar(db, "authenticated", tienda, funcion, JSON.parse(JSON.stringify(argumentos)) as Fila));
  },
  from: (tabla: string) => ({ select: (columnas: string) => ({ eq: (columna: string, valor: string) => ({
    maybeSingle: () => {
      const sql = LECTURAS[`${tabla} ${columnas} ${columna}`];
      assert.ok(sql, `una lectura que esta prueba no conoce: ${tabla} ${columnas} ${columna}`);
      return comoSupabase(como<{ fila: Fila }>(db, "authenticated", tienda, sql, [valor]).then(([primera]) => primera?.fila ?? null));
    },
  }) }) }),
});

/** La tienda contesta «Hola» desde el chat. `antesDePreparar`: lo que pasa cuando ya se pidio la llave. */
async function contestar(tienda: string, { red, conversacion }: Lugar, antesDePreparar = async (): Promise<unknown> => null) {
  const sentry = sentryEspia();
  const acciones = await cargarReal<Acciones>(`app/(marketplace)/chat/${red === "whatsapp" ? "whatsapp" : "redes"}/actions.ts`, {
    stubs: {
      "@/lib/supabase/server": { createClient: async () => sesionDe(tienda, antesDePreparar) },
      "@/lib/supabase/admin": {
        createAdminClient: () => ({ rpc: (funcion: string, argumentos: Fila) => comoSupabase(llamar(db, "service_role", null, funcion, argumentos)) }),
      },
      "@/lib/rate-limit": { metaEnvioRateLimit: null, whatsappEnvioRateLimit: null, readHeavyRateLimit: null, enforce: async () => ({ ok: true }) },
      "next/server": { after: () => undefined },
      "next/cache": { revalidatePath: () => undefined },
      "@sentry/nextjs": sentry,
    },
    globales: { fetch: meta },
  });
  pedidas.length = 0;
  const responder = red === "whatsapp" ? acciones.responderWhatsApp : acciones.responderRedes;
  const resultado = await responder({ conversacionId: conversacion, texto: "Hola" });
  const avisos = [...sentry.captureException.llamadas, ...sentry.captureMessage.llamadas].map(([que]) => String(que));
  return { resultado, pedidas: [...pedidas], avisos };
}

// --- Las tiendas ---

const cuentaDe = (red: Red): Cuenta => (red === "whatsapp" ? telefono() : { ...pagina(), ...(red === "instagram" ? { cuenta_id: idDeMeta() } : {}) });

/** Alguien le escribe por ahi, y con eso se le puede contestar. */
async function lugar(tienda: string, red: Red, canal: string): Promise<Lugar> {
  const [tabla, columnas, valores] = red === "whatsapp"
    ? ["conversaciones_whatsapp", "wa_id", ["5212220000000"]]
    : ["conversaciones_meta", "contacto_id, plataforma", [idDeMeta(), red]];
  const { rows } = await db.query<{ id: string }>(
    `insert into public.${tabla} (canal_id, negocio_id, ultimo_entrante_at, ${columnas})
     values ($1, $2, now(), ${valores.map((_, i) => `$${i + 3}`).join(", ")}) returning id`, [canal, tienda, ...valores]);
  return { tienda, red, canal, conversacion: rows[0]!.id };
}

async function conectadaPorElEquipo(red: Red): Promise<Lugar> {
  const tienda = await nuevaTienda(db, { negocio: "Fonda Lupe", piloto: false });
  const { cuenta_id, pagina_id, waba_id } = cuentaDe(red);
  const [funcion, argumentos]: [string, Fila] = red === "whatsapp"
    ? ["conectar_canal_whatsapp", { p_phone_number_id: cuenta_id, p_waba_id: waba_id }]
    : ["conectar_canal_meta", { p_plataforma: red, p_cuenta_id: cuenta_id, p_pagina_id: pagina_id, p_nombre_mostrado: "Fonda Lupe" }];
  return lugar(tienda, red, await llamar<string>(db, "authenticated", ADMIN, funcion, { p_negocio_id: tienda, ...argumentos }));
}

async function conectadaPorSuTienda(red: Red, cuenta = cuentaDe(red)) {
  const tienda = await nuevaTienda(db);
  const { canal, llave } = await r.conectar(tienda, red, cuenta);
  return { ...(await lugar(tienda, red, canal)), cuenta, llave };
}

const mensajesDe = async ({ red, conversacion }: Lugar) => (await db.query<Fila>(
  `select estado, error_codigo from public.${red === "whatsapp" ? "mensajes_whatsapp" : "mensajes_meta"} where conversacion_id = $1 order by created_at`,
  [conversacion])).rows;
const conexionDe = async ({ red, canal }: Lugar) => (await db.query<Fila>(
  `select c.conexion, l.estado, l.llave_cifrada from public.${red === "whatsapp" ? "canales_whatsapp" : "canales_meta"} c
   join redes_privadas.llaves l on c.id = coalesce(l.canal_whatsapp_id, l.canal_meta_id) where c.id = $1 order by l.created_at`, [canal])).rows;

/** Con que llaves se pidio, en orden: en Instagram y Messenger, primero el token de la pagina. */
const llavesDe = (red: Red, llave: string) => (red === "whatsapp" ? [llave] : [llave, deSuPagina(llave)]);
const ENVIADO = { estado: "enviado", error_codigo: null };

const equipo: Array<{ donde: Lugar; antes: Peticion[] }> = [];

before(async () => {
  Object.assign(process.env, entorno(1), {
    NEXT_PUBLIC_VICINO_BANDEJA_META: "1", NEXT_PUBLIC_VICINO_BANDEJA_WHATSAPP: "1",
    WHATSAPP_ACCESS_TOKEN: TOKEN_DE_VICINO, WHATSAPP_APP_SECRET: APP_SECRET,
  });
  db = await crearBaseDeRedes();
  r = pasosEn(db, await cargarCofre());
  for (const red of REDES) {
    const donde = await conectadaPorElEquipo(red);
    const { resultado, pedidas: antes } = await contestar(donde.tienda, donde);
    assert.ok(resultado.ok, `${red}: se contesta sin la migracion`);
    equipo.push({ donde, antes });
  }
  await aplicar(db, MIGRACION);
});
after(() => db?.close());

test("lo que conecto el equipo se contesta igual sin la migracion y con ella: con el token de VICINO y sin prueba", async () => {
  for (const { donde, antes } of equipo) {
    const { resultado, pedidas: ahora, avisos } = await contestar(donde.tienda, donde);
    assert.deepEqual([resultado.ok, avisos], [true, []], donde.red);
    assert.deepEqual(ahora, antes);
    assert.deepEqual(ahora.map(({ bearer, prueba }) => [bearer, prueba]), llavesDe(donde.red, TOKEN_DE_VICINO).map((llave) => [llave, null]));
    assert.deepEqual(await mensajesDe(donde), [ENVIADO, ENVIADO]);
  }
});

test("cada tienda contesta con su llave, y con su prueba", async () => {
  for (const red of REDES) {
    const [ana, beto] = [await conectadaPorSuTienda(red), await conectadaPorSuTienda(red)];
    for (const suya of [ana, beto]) {
      const { resultado, pedidas: salieron, avisos } = await contestar(suya.tienda, suya);
      assert.deepEqual([resultado.ok, avisos], [true, []], red);
      assert.deepEqual(salieron.map(({ bearer, prueba }) => [bearer, prueba]), llavesDe(red, suya.llave.valor).map((llave) => [llave, pruebaDe(llave)]));
      assert.deepEqual(await mensajesDe(suya), [ENVIADO]);
    }
  }
});

test("en la conversacion de otra tienda no se contesta, ni con la llave de una ni con la de la otra", async () => {
  for (const red of REDES) {
    const [ana, beto] = [await conectadaPorSuTienda(red), await conectadaPorSuTienda(red)];
    const sinCuenta = await nuevaTienda(db);
    for (const otra of [beto.tienda, sinCuenta]) {
      assert.deepEqual(await contestar(otra, ana), NO_ESTA, red);
    }
    assert.deepEqual(await mensajesDe(ana), []);
  }
});

test("si la cuenta pasa a otra tienda cuando la llave ya se pidio, no sale nada", async () => {
  for (const red of REDES) {
    const ana = await conectadaPorSuTienda(red);
    const beto = await nuevaTienda(db);
    const quitar = red === "whatsapp" ? "eliminar_canal_whatsapp" : "eliminar_canal_meta";
    let deBeto: Awaited<ReturnType<typeof r.conectar>> | undefined;
    const intento = await contestar(ana.tienda, ana, async () => {
      await llamar(db, "authenticated", ADMIN, quitar, { p_canal_id: ana.canal });
      deBeto = await r.conectar(beto, red, ana.cuenta);
    });
    assert.deepEqual(intento, NO_ESTA, red);
    assert.ok(deBeto);
    const { resultado, pedidas: salieron } = await contestar(beto, await lugar(beto, red, deBeto.canal));
    assert.ok(resultado.ok);
    assert.deepEqual(salieron.map(({ bearer }) => bearer), llavesDe(red, deBeto.llave.valor));
  }
});

test("una llave que Meta rechaza dos veces se tira, la conversacion se queda, y al volver a conectar se contesta con la nueva", async () => {
  for (const red of REDES) {
    const ana = await conectadaPorSuTienda(red);
    revocadas.add(ana.llave.valor);
    const primero = await contestar(ana.tienda, ana);
    assert.deepEqual([primero.resultado, primero.avisos], [reconectar(red), []], "lo arregla el vendedor, no el equipo");
    assert.deepEqual(primero.pedidas.map(({ bearer }) => bearer), [ana.llave.valor, ana.llave.valor]);
    const TIRADA = { conexion: "reconectar", estado: "retirada", llave_cifrada: null };
    assert.deepEqual(await conexionDe(ana), [TIRADA]);
    const FALLIDO = { estado: "fallido", error_codigo: -3 };
    assert.deepEqual(await mensajesDe(ana), [FALLIDO]);

    assert.deepEqual(await contestar(ana.tienda, ana), { resultado: reconectar(red), pedidas: [], avisos: [] });
    assert.deepEqual(await mensajesDe(ana), [FALLIDO], "sin llave no se prepara nada");

    const { canal, llave } = await r.conectar(ana.tienda, red, ana.cuenta);
    assert.equal(canal, ana.canal, "la misma cuenta, con sus conversaciones");
    const { resultado, pedidas: salieron } = await contestar(ana.tienda, ana);
    assert.ok(resultado.ok);
    assert.deepEqual(salieron.map(({ bearer }) => bearer), llavesDe(red, llave.valor));
  }
});

test("si el vendedor vuelve a conectar mientras Meta rechaza la llave de antes, la nueva se queda", async () => {
  for (const red of REDES) {
    const ana = await conectadaPorSuTienda(red);
    revocadas.add(ana.llave.valor);
    const { resultado, avisos } = await contestar(ana.tienda, ana, () => r.conectar(ana.tienda, red, ana.cuenta));
    assert.deepEqual(resultado, { ok: false, error: `${NOMBRE[red]} no reconoció tu conexión esta vez. Intenta de nuevo en un momento.` });
    assert.match(avisos.join(), /^\S+ rechazo un envio \(-4\)$/);
    const [antes, ahora] = await conexionDe(ana);
    assert.deepEqual([antes?.estado, ahora?.estado, ahora?.conexion], ["retirada", "activa", "conectando"], red);
    assert.ok((await contestar(ana.tienda, ana)).resultado.ok);
  }
});
