import assert from "node:assert/strict";
import test from "node:test";
import { cargarReal } from "../pruebas/cargar-real";

type Config = typeof import("./config");
/** Con las dos bandejas encendidas, salvo que se diga otra cosa. */
const cargar = ({ meta = true, whatsapp = true } = {}) => cargarReal<Config>("lib/redes/config.ts", {
  stubs: { "@/lib/redes/bandera": { BANDEJA_META_ACTIVA: meta }, "@/lib/whatsapp/bandera": { BANDEJA_WHATSAPP_ACTIVA: whatsapp } },
});

const WHATSAPP = {
  WHATSAPP_ACCESS_TOKEN: "TOKEN-WA",
  WHATSAPP_GRAPH_VERSION: "v28.0",
  WHATSAPP_VERIFY_TOKEN: "verificacion-de-whatsapp",
  WHATSAPP_APP_SECRET: "secreto-de-whatsapp-0123",
};

test("es la misma app de Meta: sin valores propios valen los de WhatsApp", async () => {
  const c = await cargar();
  assert.deepEqual(c.configuracionMeta(WHATSAPP), { token: "TOKEN-WA", version: "v28.0", baseUrl: "https://graph.facebook.com" });
  assert.equal(c.tokenVerificacionMeta(WHATSAPP), "verificacion-de-whatsapp");
  assert.equal(c.secretoAppMeta(WHATSAPP), "secreto-de-whatsapp-0123");
});

test("con valores propios mandan los propios", async () => {
  const c = await cargar();
  const env = {
    ...WHATSAPP,
    META_ACCESS_TOKEN: " TOKEN-META ",
    META_GRAPH_VERSION: "v29.0",
    META_VERIFY_TOKEN: "verificacion-de-las-redes",
    META_APP_SECRET: "otro-secreto-de-prueba",
  };
  assert.deepEqual(c.configuracionMeta(env), { token: "TOKEN-META", version: "v29.0", baseUrl: "https://graph.facebook.com" });
  assert.equal(c.tokenVerificacionMeta(env), "verificacion-de-las-redes");
  assert.equal(c.secretoAppMeta(env), "otro-secreto-de-prueba");
});

test("a donde se llama con la llave de una tienda: manda la version propia y no hace falta ningun token", async () => {
  const c = await cargar();
  assert.deepEqual(c.direccionDeMeta({ META_GRAPH_VERSION: "v29.0", WHATSAPP_GRAPH_VERSION: "v28.0" }), {
    version: "v29.0",
    baseUrl: "https://graph.facebook.com",
  });
  assert.equal(c.direccionDeMeta({ WHATSAPP_GRAPH_VERSION: "v28.0" }).version, "v28.0");
});

test("una variable propia vacia no tapa la de WhatsApp, y sin ninguna no hay configuracion", async () => {
  const c = await cargar();
  assert.equal(c.configuracionMeta({ ...WHATSAPP, META_ACCESS_TOKEN: "  " })?.token, "TOKEN-WA");
  assert.equal(c.configuracionMeta({}), null);
  assert.equal(c.tokenVerificacionMeta({}), null);
  assert.equal(c.secretoAppMeta({}), null);
});

test("la ventana de Meta: el id de la app y la configuracion de cada red son solo cifras", async () => {
  const c = await cargar();
  const env = { META_APP_ID: " 100000000000001 ", META_LOGIN_CONFIG_MESSENGER: "200000000000002", META_LOGIN_CONFIG_INSTAGRAM: " 400000000000004 " };
  assert.equal(c.idDeAppMeta(env), "100000000000001");
  assert.equal(c.configuracionDeLaVentana("messenger", env), "200000000000002");
  assert.equal(c.configuracionDeLaVentana("instagram", env), "400000000000004");
  for (const mal of [undefined, "", "  ", "1234", "mi-app", "100000000000001,2"]) {
    assert.equal(c.idDeAppMeta({ META_APP_ID: mal }), null);
    assert.equal(c.configuracionDeLaVentana("messenger", { META_LOGIN_CONFIG_MESSENGER: mal }), null);
    // La de una red no vale para otra.
    assert.equal(c.configuracionDeLaVentana("instagram", { ...env, META_LOGIN_CONFIG_INSTAGRAM: mal }), null);
  }
  assert.equal(c.configuracionDeLaVentana("whatsapp", env), null);
});

test("WhatsApp se enciende con su propia configuracion, y no presta la de las otras", async () => {
  const c = await cargar();
  const todas = { META_LOGIN_CONFIG_MESSENGER: "200000000000002", META_LOGIN_CONFIG_INSTAGRAM: "400000000000004", META_LOGIN_CONFIG_WHATSAPP: " 900000000000009 " };
  assert.equal(c.configuracionDeLaVentana("whatsapp", todas), "900000000000009");
  assert.equal(c.configuracionDeLaVentana("messenger", { META_LOGIN_CONFIG_WHATSAPP: "900000000000009" }), null);
  for (const mal of [undefined, "", "1234", "la-de-whatsapp"]) {
    assert.equal(c.configuracionDeLaVentana("whatsapp", { ...todas, META_LOGIN_CONFIG_WHATSAPP: mal }), null, String(mal));
  }
});

test("una red se conecta solo con su bandeja encendida: la de Instagram y Messenger, o la de WhatsApp", async () => {
  const env = { META_LOGIN_CONFIG_MESSENGER: "200000000000002", META_LOGIN_CONFIG_INSTAGRAM: "400000000000004", META_LOGIN_CONFIG_WHATSAPP: "900000000000009" };
  for (const [encendidas, sePueden] of [
    [{}, ["instagram", "messenger", "whatsapp"]],
    [{ meta: false }, ["whatsapp"]],
    [{ whatsapp: false }, ["instagram", "messenger"]],
    [{ meta: false, whatsapp: false }, []],
  ] as const) {
    const { configuracionDeLaVentana } = await cargar(encendidas);
    assert.deepEqual((["instagram", "messenger", "whatsapp"] as const).filter((red) => configuracionDeLaVentana(red, env) !== null), sePueden, JSON.stringify(encendidas));
  }
});

test("la llave de una tienda se usa con el secreto y la version de su red", async () => {
  const c = await cargar();
  const env = { ...WHATSAPP, META_GRAPH_VERSION: "v29.0", META_APP_SECRET: "otro-secreto-de-prueba" };
  assert.deepEqual(c.appDeLaRed("whatsapp", env), { secreto: "secreto-de-whatsapp-0123", version: "v28.0", baseUrl: "https://graph.facebook.com" });
  for (const red of ["instagram", "messenger"] as const) {
    assert.deepEqual(c.appDeLaRed(red, env), { secreto: "otro-secreto-de-prueba", version: "v29.0", baseUrl: "https://graph.facebook.com" });
  }
  // Con el de las otras dos no se comprobaria ningun aviso de WhatsApp.
  assert.equal(c.appDeLaRed("whatsapp", { META_APP_SECRET: "otro-secreto-de-prueba" }).secreto, null);
});
