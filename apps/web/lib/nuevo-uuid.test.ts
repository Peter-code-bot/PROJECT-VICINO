import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal, espia } from "./pruebas/cargar-real";

const conCrypto = async (crypto: object) =>
  (await cargarReal<typeof import("./nuevo-uuid")>("lib/nuevo-uuid.ts", { globales: { crypto } })).nuevoUuid();

test("con randomUUID, el del navegador", async () => {
  assert.equal(await conCrypto({ randomUUID: () => "el-del-navegador" }), "el-del-navegador");
});

test("sin randomUUID, uno de la version 4 con los bytes que toquen", async () => {
  const todos = (valor: number) => ({ getRandomValues: (bytes: Uint8Array) => bytes.fill(valor) });
  assert.equal(await conCrypto(todos(0x00)), "00000000-0000-4000-8000-000000000000");
  assert.equal(await conCrypto(todos(0xff)), "ffffffff-ffff-4fff-bfff-ffffffffffff");
  assert.equal(await conCrypto({ getRandomValues: (bytes: Uint8Array) => bytes.map((_, i) => i) }), "00010203-0405-4607-8809-0a0b0c0d0e0f");
});

type Arranque = { enLaApp?: boolean; init?: () => void };

/** Arranca la web con ese `crypto`, como lo hace Next: el archivo corre entero antes de pintar nada. */
async function arrancar(crypto: object, { enLaApp = false, init = () => {} }: Arranque = {}): Promise<void> {
  await cargarReal("instrumentation-client.ts", {
    stubs: {
      "@sentry/nextjs": { init, makeFetchTransport: () => ({}) },
      "@supabase/sentry-js-integration": { supabaseIntegration: () => ({}) },
      "./lib/observability/sentry-nativo": { iniciarSentryNativo: async () => {}, empezarRutaNativa: espia() },
    },
    globales: {
      crypto,
      window: { location: { pathname: "/", href: "https://vicinomarket.com/" }, ...(enLaApp && { Capacitor: { isNativePlatform: () => true } }) },
      // Un telefono modesto no baja la grabacion: aqui no hace falta.
      navigator: { deviceMemory: 1 },
    },
  });
}

type Llave = { randomUUID?: () => string; getRandomValues: (bytes: Uint8Array) => Uint8Array };
const deIos15 = (): Llave => ({ getRandomValues: (bytes) => bytes.fill(0xff) });

test("al arrancar, un iPhone sin randomUUID ya lo tiene, en la web y en la app", async () => {
  for (const enLaApp of [false, true]) {
    const crypto = deIos15();
    await arrancar(crypto, { enLaApp });
    assert.equal(crypto.randomUUID?.(), "ffffffff-ffff-4fff-bfff-ffffffffffff", enLaApp ? "app" : "web");
  }
});

test("queda puesto antes de iniciar Sentry: si eso falla, publicar sigue sirviendo", async () => {
  const crypto = deIos15();
  await assert.rejects(arrancar(crypto, { init: () => { throw new Error("sintetico"); } }), /sintetico/);
  assert.equal(typeof crypto.randomUUID, "function");
});

test("al arrancar no cambia el del navegador que si lo trae, ni falla donde no se deja poner", async () => {
  const propio = () => "el-del-navegador";
  const crypto = { ...deIos15(), randomUUID: propio };
  await arrancar(crypto);
  assert.equal(crypto.randomUUID, propio);
  await assert.doesNotReject(arrancar(Object.freeze(deIos15())));
});
