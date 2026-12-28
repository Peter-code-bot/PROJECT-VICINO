/**
 * public/conectar/viaje.js, el guion que abre las tres redes, corrido sobre la página real
 * (lib/pruebas/pagina-fingida.ts). Toma el boleto del fragmento, lo borra de la barra y lo
 * cambia por la tienda. Lo que sigue en WhatsApp está en guion-de-whatsapp.test.ts.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { LO_QUE_NO_USAN, abrirPagina, leerGuion, loLeeSafari154, type PaginaFingida } from "../pruebas/pagina-fingida";
import type { RedConectable } from "./estados-de-conexion";
import { paginaParaAbrir } from "./paginas-del-viaje";

const GUION = leerGuion("viaje.js");
const BOLETO = `${"Ab-_9".repeat(8)}xyz`;
const TIENDA = { red: "instagram", tienda: "Panadería <b>Ana</b>", usuario: "panaderia-ana", desde: "1 de marzo de 2026", destino: "https://www.facebook.com/dialog/oauth?state=x" };

type Contesta = (cuerpo: string) => Response | Promise<Response>;
const conTienda = (cambios: object = {}): Contesta => () => Response.json({ ...TIENDA, ...cambios });

const abrir = ({ red = "instagram", fragmento = `#boleto=${BOLETO}`, consulta = "", contesta = conTienda() }: { red?: RedConectable; fragmento?: string; consulta?: string; contesta?: Contesta } = {}): Promise<PaginaFingida> =>
  abrirPagina({ html: paginaParaAbrir({ red, vicino: "https://vicinomarket.com" }), guiones: ["viaje.js"], direccion: `/conectar/${red}${consulta}${fragmento}`, contesta });

test("cambia el boleto por la tienda y deja continuar con Meta", async () => {
  const pagina = await abrir();
  assert.deepEqual(pagina.seVe(), ["tienda"]);
  assert.deepEqual(pagina.dato("tienda"), ["Panadería <b>Ana</b>"], "va como texto: nadie lo interpreta");
  assert.deepEqual(pagina.dato("usuario"), ["@panaderia-ana"]);
  assert.deepEqual(pagina.dato("desde"), ["1 de marzo de 2026"]);
  assert.equal(pagina.uno("seguir").hidden, false);
  assert.equal(pagina.uno("seguir").href, TIENDA.destino);
  assert.equal(pagina.uno("sin-meta").hidden, true);
  assert.equal(pagina.pedidos.length, 1);
  const { url, opciones } = pagina.pedidos[0]!;
  assert.equal(url, "/api/redes/boleto");
  assert.equal(opciones.method, "POST");
  assert.deepEqual(JSON.parse(String(opciones.body)), { boleto: BOLETO });
  // Quien no ve la pantalla se entera de que cambió.
  assert.ok(pagina.conFoco().includes("tienda h1"));
});

test("el boleto sale de la barra antes de mandarse, y no queda en ningún otro lado", async () => {
  const pagina = await abrir({ consulta: "?utm=x", fragmento: `#otra=1&boleto=${BOLETO}` });
  assert.equal(pagina.pedidos[0]!.barra, "/conectar/instagram");
  assert.equal(pagina.barra(), "/conectar/instagram");
  assert.deepEqual(pagina.consola, []);
  // Nada de guardarlo: ni sessionStorage, ni localStorage, ni una cookie, ni el historial.
  assert.doesNotMatch(GUION, LO_QUE_NO_USAN);
});

test("sin un boleto entero no se pide nada: se venció", async () => {
  for (const fragmento of ["", "#", "#boleto=", "#boleto=corto", `#boleto=${BOLETO}x`, `#boleto=${BOLETO.slice(1)}`, `#boletos=${BOLETO}`, `#boleto=${"<".repeat(43)}`]) {
    const pagina = await abrir({ fragmento });
    assert.deepEqual(pagina.seVe(), ["vencida"], fragmento);
    assert.deepEqual(pagina.pedidos, [], fragmento);
    assert.equal(pagina.barra(), "/conectar/instagram", fragmento);
  }
});

test("un boleto que ya no vale, o que es de otra red, se venció", async () => {
  for (const status of [400, 403, 404, 410]) {
    assert.deepEqual((await abrir({ contesta: () => Response.json({ error: "x" }, { status }) })).seVe(), ["vencida"], String(status));
  }
  // El 404 de un dominio donde el viaje no existe es una página, no un dato.
  assert.deepEqual((await abrir({ contesta: () => new Response("<!doctype html>", { status: 404 }) })).seVe(), ["vencida"]);
  const deOtraRed = await abrir({ red: "messenger" });
  assert.deepEqual(deOtraRed.seVe(), ["vencida"]);
  assert.deepEqual(deOtraRed.dato("tienda"), [""]);
});

test("si se corta la red o el servidor falla, se dice y se reintenta con el mismo boleto", async () => {
  const FALLOS: Array<[string, Contesta, string]> = [
    ["sin internet", () => { throw new TypeError("Failed to fetch"); }, "Revisa tu internet e inténtalo de nuevo."],
    ["500", () => Response.json({}, { status: 500 }), "Revisa tu internet e inténtalo de nuevo."],
    ["503", () => Response.json({ error: "No pudimos abrir tu conexión." }, { status: 503 }), "No pudimos abrir tu conexión."],
    ["429", () => Response.json({ error: "Espera un minuto." }, { status: 429 }), "Espera un minuto."],
    ["una respuesta que no es JSON", () => new Response("<html>", { status: 200 }), "Revisa tu internet e inténtalo de nuevo."],
  ];
  for (const [caso, falla, motivo] of FALLOS) {
    let intentos = 0;
    const pagina = await abrir({ contesta: (cuerpo) => (++intentos === 1 ? falla(cuerpo) : conTienda()(cuerpo)) });
    assert.deepEqual(pagina.seVe(), ["sin-respuesta"], caso);
    assert.deepEqual(pagina.dato("motivo"), [motivo], caso);
    pagina.uno("reintentar").tocar();
    assert.deepEqual(pagina.seVe(), ["abriendo"], caso);
    await pagina.asentar();
    assert.deepEqual(pagina.seVe(), ["tienda"], caso);
    assert.deepEqual(pagina.pedidos.map(({ opciones }) => JSON.parse(String(opciones.body)).boleto), [BOLETO, BOLETO], caso);
    assert.deepEqual(pagina.consola, [], caso);
  }
});

test("si todavía no se puede ir a Meta, enseña la tienda y lo dice, sin un botón que no lleva a nada", async () => {
  const pagina = await abrir({ contesta: conTienda({ destino: null }) });
  assert.deepEqual(pagina.seVe(), ["tienda"]);
  assert.equal(pagina.uno("seguir").hidden, true);
  assert.equal(pagina.uno("seguir").href, undefined);
  assert.equal(pagina.uno("sin-meta").hidden, false);
});

test("si el guion de WhatsApp no cargó, no hay botón y se dice por qué", async () => {
  // Esta página se abre sin whatsapp.js, que es quien recibe la ventana y pone el botón.
  const pagina = await abrir({ red: "whatsapp", contesta: conTienda({ red: "whatsapp", destino: undefined, ventana: { app: "100000000000001" } }) });
  assert.deepEqual([pagina.seVe(), pagina.uno("seguir").hidden, pagina.uno("sin-meta").hidden], [["tienda"], true, false]);
});

test("lo que regrese a la dirección, en un navegador que no abre ventanas, se borra y no cuenta como conectar", async () => {
  // Meta no dice si pasa ni con qué regresa: la página no lo lee, sea lo que sea.
  for (const red of ["instagram", "whatsapp"] as const) for (const [consulta, fragmento] of [["?code=uno&state=dos", ""], ["", "#access_token=uno&code=dos"], ["?code=uno", "#access_token=dos"]] as const) {
    const pagina = await abrir({ red, consulta, fragmento });
    assert.deepEqual([pagina.seVe(), pagina.barra(), pagina.pedidos], [["vencida"], `/conectar/${red}`, []], consulta + fragmento);
  }
});

test("lo lee un Safari 15.4 tal como está, sin compilar", () => loLeeSafari154(GUION));
