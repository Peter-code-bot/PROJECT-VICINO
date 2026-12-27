/**
 * Preguntar a Meta por el nombre de quien escribe pone su id en la direccion:
 * graph.facebook.com/v27.0/<persona>?fields=... (lib/redes/graph.ts). Sentry copia
 * esa direccion en el span de cada peticion, y Next ademas nombra uno con ella.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";

import { cargarReal, sentryEspia } from "../pruebas/cargar-real";
import { TAREAS, metaFalso } from "../pruebas/meta-falso";
import { sanearEvento, sanearUrl } from "./saneo-ubicacion";

type Graph = typeof import("../redes/graph");
type Config = typeof import("../redes/config");
type Cofre = typeof import("../redes/cofre");

const PERSONA = "8000000000000001";
const PAGINA = "100200300400500";

test("la direccion con la que se pregunta a Meta por una persona va sin su id", async () => {
  const { leerPerfilDeRed, enviarTextoDeRed } = await cargarReal<Graph>("lib/redes/graph.ts");
  const { configuracionMeta } = await cargarReal<Config>("lib/redes/config.ts");
  const pedidas: string[] = [];
  const red: typeof fetch = async (url) => {
    pedidas.push(String(url));
    return Response.json({ name: "Ana", message_id: "m_sintetico" });
  };
  const cliente = { ...configuracionMeta({ META_ACCESS_TOKEN: "sintetico" })!, fetch: red };
  const destino = { red: "instagram", paginaId: PAGINA, contactoId: PERSONA } as const;
  await leerPerfilDeRed(cliente, destino);
  await enviarTextoDeRed(cliente, { ...destino, texto: "Hola" });
  const [perfil = "", envio = ""] = pedidas;
  assert.ok(perfil.startsWith("https://graph.facebook.com/") && perfil.includes(PERSONA), perfil);

  const ruta = new URL(perfil).pathname;
  const crudo = {
    contexts: { trace: { data: { "url.full": perfil, "url.path": ruta } } },
    breadcrumbs: [{ category: "http", data: { url: perfil, "http.method": "GET" } }],
    spans: [
      { description: `GET ${perfil.split("?")[0]}`, data: { "http.url": perfil, "url.full": perfil, "url.path": ruta, "http.target": ruta } },
      { description: `fetch GET ${perfil}`, data: { "http.url": perfil } },
    ],
  };
  const enviado = JSON.stringify(sanearEvento(crudo));
  assert.ok(!enviado.includes(PERSONA), enviado);
  assert.ok(enviado.includes("https://graph.facebook.com/v27.0/[redactado]"), enviado);

  // La de un envio lleva la pagina del negocio y no a la persona: se queda, para diagnosticar.
  assert.ok(envio.includes(PAGINA) && !envio.includes(PERSONA), envio);
  for (const igual of [envio, "/v2/8000000000000001", "https://vicinomarket.com/v27.0/abc", "/pedidos/8000000000000001"]) {
    assert.equal(sanearUrl(igual), igual);
  }
});

test("la prueba que acompaña a la llave de una tienda sale tapada, y la llave no va en la direccion", async () => {
  const { leerPerfilDeRed } = await cargarReal<Graph>("lib/redes/graph.ts");
  const { Llave, pruebaDelAppSecret } = await cargarReal<Cofre>("lib/redes/cofre.ts");
  const valor = randomBytes(24).toString("hex");
  const prueba = pruebaDelAppSecret(new Llave(valor), randomBytes(16).toString("hex"));
  let pedida = "";
  const cliente = {
    version: "v27.0",
    baseUrl: "https://graph.facebook.com",
    token: new Llave(valor),
    tienda: { prueba: () => prueba, rechazada: async () => 0 },
    fetch: (async (url) => {
      pedida = String(url);
      return Response.json({});
    }) as typeof fetch,
  };
  await leerPerfilDeRed(cliente, { red: "instagram", paginaId: PAGINA, contactoId: PERSONA });
  assert.ok(pedida.includes(prueba) && !pedida.includes(valor), pedida);
  const enviado = sanearUrl(pedida);
  assert.ok(!enviado.includes(prueba) && !enviado.includes(PERSONA), enviado);
  assert.ok(enviado.includes("fields=name,username"), "lo demas se queda, para diagnosticar");
});

test("de conectar una cuenta no sale el App Secret, ni el codigo, ni la llave, ni el estado de la ventana", async () => {
  const { direccionEnMeta, canjearEnMeta } = await cargarReal<typeof import("../redes/meta-login")>("lib/redes/meta-login.ts", {
    stubs: {
      "@sentry/nextjs": sentryEspia(), "@/lib/supabase/admin": { createAdminClient: () => ({ rpc: async () => ({ data: null, error: null }) }) },
      "@/lib/redes/bandera": { BANDEJA_META_ACTIVA: true },
    },
  });
  const [secreto, estado] = [randomBytes(16).toString("hex"), randomBytes(32).toString("hex")];
  const env = {
    META_APP_ID: "100000000000001", META_LOGIN_CONFIG_MESSENGER: "200000000000002", META_APP_SECRET: secreto,
    REDES_LLAVE_MAESTRA_1: randomBytes(32).toString("base64"), REDES_LLAVE_MAESTRA_ACTIVA: "1",
  };
  const meta = metaFalso({
    app: env.META_APP_ID, secreto, regreso: "https://conectar.vicinomarket.com/api/redes/vuelta",
    paginas: [{ id: PAGINA, name: "Panadería Ana", tasks: TAREAS }],
  });
  const vicino = "https://vicinomarket.com";
  const ventana = direccionEnMeta("messenger", estado, vicino, env)!;
  const codigo = meta.nuevoCodigo();
  await canjearEnMeta({ intento: "intento", tienda: "tienda", red: "messenger" }, codigo, { vicino, env, fetch: meta.fetch });

  const direcciones = [ventana, ...meta.peticiones.map(({ url }) => url.href)];
  const deCadaUna = (url: string) => ({
    contexts: { trace: { data: { "url.full": url, "http.query": new URL(url).search } } },
    breadcrumbs: [{ category: "http", data: { url, "http.method": "GET" } }],
    spans: [
      { description: `GET ${url}`, data: { "http.url": url, "url.full": url, "http.target": new URL(url).pathname + new URL(url).search } },
      { description: `fetch GET ${url}`, data: { "http.url": url, "url.query": new URL(url).search } },
    ],
  });
  const crudo = JSON.stringify(direcciones.map(deCadaUna));
  assert.ok([secreto, codigo, estado].every((valor) => crudo.includes(valor)), "sin esto, la prueba no miraria nada");
  const enviado = JSON.stringify(direcciones.map((url) => sanearEvento(deCadaUna(url))));
  for (const valor of [secreto, codigo, estado, ...meta.secretas]) assert.ok(!enviado.includes(valor));
  assert.ok(enviado.includes("https://graph.facebook.com/v27.0/oauth/access_token"), "a donde se llamo se queda, para diagnosticar");
});
