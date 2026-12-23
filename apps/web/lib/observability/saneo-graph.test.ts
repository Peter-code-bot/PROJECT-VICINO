/**
 * Preguntar a Meta por el nombre de quien escribe pone su id en la direccion:
 * graph.facebook.com/v27.0/<persona>?fields=... (lib/redes/graph.ts). Sentry copia
 * esa direccion en el span de cada peticion, y Next ademas nombra uno con ella.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";

import { cargarReal } from "../pruebas/cargar-real";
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
