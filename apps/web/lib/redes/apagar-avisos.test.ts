/**
 * Lo que se espera al quitar los avisos, a la base y a Meta: 4 segundos. Lo demás de
 * apagar-avisos.ts, con la base, las llaves y un Meta fingido, va en scripts/test-soltar-mis-redes.ts.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { mock, test } from "node:test";
import { WEB, cargarReal, sentryEspia } from "../pruebas/cargar-real";
import { relojDeMentira } from "../pruebas/meta-falso";

const CUENTA = { id: "canal", cuenta_id: "17840000000004321", pagina_id: "17840000000004321" };
/** Los avisos de un número son de su cuenta de WhatsApp: es la que hace falta para quitarlos a mano. */
const DE_WHATSAPP = { id: "canal", cuenta_id: "400000000000004", pagina_id: "600000000000006" };
const laDe = (red: string) => (red === "whatsapp" ? DE_WHATSAPP : CUENTA);
const enSentry = (red: string, paso: string, codigo = "sin_codigo") =>
  ({ level: "warning", tags: { action: "apagarAvisos", red, paso, codigo }, extra: { cuentaEnMeta: laDe(red).pagina_id } });
/** No contesta: solo acaba cuando se le corta la espera. */
const callado = (hasta: AbortSignal) => new Promise<never>((_, corta) => hasta.addEventListener("abort", () => corta(hasta.reason)));

const SU_LLAVE = { ok: true, cliente: { baseUrl: "https://meta.test", version: "v1", token: { revelar: () => "llave" }, tienda: { prueba: () => "prueba" } } };

/** Con Meta callado. La base dice que nadie más usa esa página o esa cuenta, si no se le pide otra cosa. */
async function conMetaCallado({ laBase = async () => ({ data: [] }), compartida = async () => ({ data: false, error: null }), llave = SU_LLAVE, meta = callado }: {
  laBase?: (hasta: AbortSignal) => Promise<unknown>; compartida?: () => Promise<unknown>; llave?: object; meta?: (hasta: AbortSignal) => Promise<Response>;
} = {}) {
  const [sentry, pedidas] = [sentryEspia(), [] as string[]];
  const filtro = { select: () => filtro, eq: () => filtro, abortSignal: (hasta: AbortSignal) => ({ throwOnError: () => laBase(hasta) }) };
  const rpc = (funcion: string, argumentos: unknown) => {
    assert.deepEqual([funcion, argumentos], ["otra_tienda_usa_la_cuenta_de_whatsapp", { p_negocio_id: "tienda", p_waba_id: DE_WHATSAPP.pagina_id }]);
    return compartida();
  };
  const { prepararApagado } = await cargarReal<typeof import("./apagar-avisos")>("lib/redes/apagar-avisos.ts", {
    stubs: {
      "@sentry/nextjs": sentry,
      "@/lib/supabase/admin": { createAdminClient: () => ({ from: () => filtro, rpc }) },
      "./llave-de-canal": { llaveDeCanal: async () => llave },
      "./config": { idDeAppMeta: () => "app", secretoAppMeta: () => "secreto", direccionDeMeta: () => ({ baseUrl: "https://meta.test", version: "v1" }) },
    },
    globales: { fetch: (url: string, { method, signal }: RequestInit) => {
      pedidas.push(`${method} ${new URL(url).pathname}`);
      return meta(signal!);
    } },
  });
  return { prepararApagado, pedidas, avisos: () => sentry.captureMessage.llamadas.map(([, contexto]) => contexto) };
}

/** Si ya terminó, después de dejar correr lo que estuviera listo. */
async function termino(esperando: Promise<unknown>): Promise<boolean> {
  const todavia = Symbol();
  return (await Promise.race([esperando, new Promise((sigue) => setImmediate(sigue, todavia))])) !== todavia;
}

test("si Meta no contesta, a los 4 segundos se sigue y queda qué cuenta es", async (t) => {
  const reloj = relojDeMentira(t.mock);
  for (const red of ["messenger", "instagram", "whatsapp"] as const) {
    const { prepararApagado, pedidas, avisos } = await conMetaCallado();
    const apagando = (await prepararApagado(laDe(red), red, "tienda"))();
    assert.equal(await termino(apagando), false);
    reloj.pasar(3_999);
    assert.equal(await termino(apagando), false, red);
    reloj.pasar(1);
    assert.equal(await termino(apagando), true, red);
    assert.equal(await apagando, true, "se le llegó a pedir");
    assert.deepEqual(pedidas, [`DELETE /v1/${laDe(red).pagina_id}/subscribed_apps`]);
    assert.deepEqual(avisos(), [enSentry(red, "quitar")]);
  }
});

test("si la base no contesta quién más usa la página o la cuenta, a los 4 segundos sus avisos se dejan", async (t) => {
  const reloj = relojDeMentira(t.mock);
  for (const red of ["messenger", "whatsapp"] as const) {
    const { prepararApagado, pedidas, avisos } = await conMetaCallado({ laBase: callado, compartida: () => new Promise(() => {}) });
    const apagando = (await prepararApagado(laDe(red), red, "tienda"))();
    reloj.pasar(3_999);
    assert.equal(await termino(apagando), false, red);
    reloj.pasar(1);
    assert.equal(await termino(apagando), true, red);
    assert.equal(await apagando, false);
    assert.deepEqual(pedidas, []);
    assert.deepEqual(avisos(), [enSentry(red, "compartida")], "el número que trae el corte no es un código de la base");
  }
});

test("los de una cuenta de WhatsApp se quitan solo si la base dice que nadie más la usa", async () => {
  const siempre = <T>(valor: T) => async () => valor;
  const meta = async () => Response.json({ success: true });
  for (const [caso, contesta, enSentryQueda] of [
    ["la usa otra tienda", { data: true, error: null }, []],
    ["la base falla", { data: null, error: { code: "57P01", message: "sin base" } }, [enSentry("whatsapp", "compartida", "57P01")]],
    ["no dice ni sí ni no", { data: null, error: null }, []],
  ] as const) {
    // Tampoco con la llave perdida: si se dejan, no hay nada que quitar a mano.
    for (const llave of [SU_LLAVE, { ok: false, codigo: null }]) {
      const { prepararApagado, pedidas, avisos } = await conMetaCallado({ compartida: siempre(contesta), llave, meta });
      assert.equal(await (await prepararApagado(DE_WHATSAPP, "whatsapp", "tienda"))(), false, caso);
      assert.deepEqual([pedidas, avisos()], [[], enSentryQueda], caso);
    }
  }
  const sola = await conMetaCallado({ meta });
  assert.equal(await (await sola.prepararApagado(DE_WHATSAPP, "whatsapp", "tienda"))(), true);
  assert.deepEqual([sola.pedidas, sola.avisos()], [[`DELETE /v1/${DE_WHATSAPP.pagina_id}/subscribed_apps`], []]);
});

test("si la base se queda colgada al leer la llave, a los 4 segundos se sigue sin ella y queda qué cuenta es", { timeout: 20_000 }, async () => {
  for (const red of ["instagram", "whatsapp"] as const) {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const sentry = sentryEspia();
      const { prepararApagado } = await cargarReal<typeof import("./apagar-avisos")>("lib/redes/apagar-avisos.ts", {
        stubs: {
          "@sentry/nextjs": sentry,
          "@/lib/supabase/admin": { createAdminClient: () => ({ rpc: async () => ({ data: false, error: null }) }) },
          "./llave-de-canal": { llaveDeCanal: () => new Promise(() => {}) },
        },
        globales: { fetch: async () => assert.fail("sin llave no se le pide nada a Meta") },
      });
      let lista: (() => Promise<boolean>) | undefined;
      const preparando = prepararApagado(laDe(red), red, "tienda").then((apagar) => { lista = apagar; });
      mock.timers.tick(3_999);
      await Promise.resolve();
      assert.equal(lista, undefined);
      mock.timers.tick(1);
      await preparando;
      assert.equal(sentry.captureMessage.llamadas.length, 0, "si al final no se suelta, no hay nada que contar");
      assert.equal(await lista!(), false);
      assert.deepEqual(sentry.captureMessage.llamadas.map(([, contexto]) => contexto), [enSentry(red, "llave")]);
    } finally {
      mock.timers.reset();
    }
  }
});

test("las migraciones que nombran los comentarios de esta carpeta están en el repositorio", () => {
  const hay = new Set(readdirSync(path.join(WEB, "../../supabase/migrations")).map((archivo) => archivo.slice(0, 14)));
  const nombradas = readdirSync(path.join(WEB, "lib/redes")).flatMap((archivo) =>
    (readFileSync(path.join(WEB, "lib/redes", archivo), "utf8").match(/\b20\d{12}\b/g) ?? []).map((cual) => ({ archivo, cual })));
  assert.ok(nombradas.length > 0);
  assert.deepEqual(nombradas.filter(({ cual }) => !hay.has(cual)), []);
});
