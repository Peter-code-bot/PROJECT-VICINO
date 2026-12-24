/**
 * Lo que se espera al quitar los avisos, a la base y a Meta: 4 segundos. Lo demás de
 * apagar-avisos.ts, con la base, las llaves y un Meta fingido, va en scripts/test-soltar-mis-redes.ts.
 */
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { cargarReal, sentryEspia } from "../pruebas/cargar-real";
import { relojDeMentira } from "../pruebas/meta-falso";

const CUENTA = { id: "canal", cuenta_id: "17840000000004321", pagina_id: "17840000000004321" };
const enSentry = (red: string, paso: string) =>
  ({ level: "warning", tags: { action: "apagarAvisos", red, paso, codigo: "sin_codigo" }, extra: { cuentaEnMeta: CUENTA.cuenta_id } });
/** No contesta: solo acaba cuando se le corta la espera. */
const callado = (hasta: AbortSignal) => new Promise<never>((_, corta) => hasta.addEventListener("abort", () => corta(hasta.reason)));

/** Con Meta callado. La base dice que nadie más usa la página, si no se le pide otra cosa. */
async function conMetaCallado({ laBase = async () => ({ data: [] }) }: { laBase?: (hasta: AbortSignal) => Promise<unknown> } = {}) {
  const [sentry, pedidas] = [sentryEspia(), [] as string[]];
  const token = { revelar: () => "llave" };
  const filtro = { select: () => filtro, eq: () => filtro, abortSignal: (hasta: AbortSignal) => ({ throwOnError: () => laBase(hasta) }) };
  const { prepararApagado } = await cargarReal<typeof import("./apagar-avisos")>("lib/redes/apagar-avisos.ts", {
    stubs: {
      "@sentry/nextjs": sentry,
      "@/lib/supabase/admin": { createAdminClient: () => ({ from: () => filtro }) },
      "./llave-de-canal": { llaveDeCanal: async () => ({ ok: true, cliente: { baseUrl: "https://meta.test", version: "v1", token, tienda: { prueba: () => "prueba" } } }) },
      "./config": { idDeAppMeta: () => "app", secretoAppMeta: () => "secreto", direccionDeMeta: () => ({ baseUrl: "https://meta.test", version: "v1" }) },
    },
    globales: { fetch: (url: string, { method, signal }: RequestInit) => {
      pedidas.push(`${method} ${new URL(url).pathname}`);
      return callado(signal!);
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
  for (const red of ["messenger", "instagram"] as const) {
    const { prepararApagado, pedidas, avisos } = await conMetaCallado();
    const apagando = (await prepararApagado(CUENTA, red, "tienda"))();
    assert.equal(await termino(apagando), false);
    reloj.pasar(3_999);
    assert.equal(await termino(apagando), false, red);
    reloj.pasar(1);
    assert.equal(await termino(apagando), true, red);
    assert.equal(await apagando, true, "se le llegó a pedir");
    assert.deepEqual(pedidas, [`DELETE /v1/${CUENTA.cuenta_id}/subscribed_apps`]);
    assert.deepEqual(avisos(), [enSentry(red, "quitar")]);
  }
});

test("si la base no contesta quién más usa la página, a los 4 segundos sus avisos se dejan", async (t) => {
  const reloj = relojDeMentira(t.mock);
  const { prepararApagado, pedidas, avisos } = await conMetaCallado({ laBase: callado });
  const apagando = (await prepararApagado(CUENTA, "messenger", "tienda"))();
  reloj.pasar(3_999);
  assert.equal(await termino(apagando), false);
  reloj.pasar(1);
  assert.equal(await termino(apagando), true);
  assert.equal(await apagando, false);
  assert.deepEqual(pedidas, []);
  assert.deepEqual(avisos(), [enSentry("messenger", "compartida")], "el número que trae el corte no es un código de la base");
});

test("si la base se queda colgada al leer la llave, a los 4 segundos se sigue sin ella y queda qué cuenta es", { timeout: 20_000 }, async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const sentry = sentryEspia();
    const { prepararApagado } = await cargarReal<typeof import("./apagar-avisos")>("lib/redes/apagar-avisos.ts", {
      stubs: { "@sentry/nextjs": sentry, "./llave-de-canal": { llaveDeCanal: () => new Promise(() => {}) } },
      globales: { fetch: async () => assert.fail("sin llave no se le pide nada a Meta") },
    });
    let lista: (() => Promise<boolean>) | undefined;
    const preparando = prepararApagado(CUENTA, "instagram", "tienda").then((apagar) => { lista = apagar; });
    mock.timers.tick(3_999);
    await Promise.resolve();
    assert.equal(lista, undefined);
    mock.timers.tick(1);
    await preparando;
    assert.equal(sentry.captureMessage.llamadas.length, 0, "si al final no se suelta, no hay nada que contar");
    assert.equal(await lista!(), false);
    assert.deepEqual(sentry.captureMessage.llamadas.map(([, contexto]) => contexto), [enSentry("instagram", "llave")]);
  } finally {
    mock.timers.reset();
  }
});
