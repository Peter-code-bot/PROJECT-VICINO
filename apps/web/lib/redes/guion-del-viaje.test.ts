/**
 * public/conectar/viaje.js, el único guion de conectar.vicinomarket.com, corrido sobre
 * la página real. Toma el boleto del fragmento, lo borra de la barra y lo cambia por
 * la tienda.
 *
 * No hay jsdom en el repo: cada elemento con `id`, `data-dato` o `tabindex` del HTML
 * es un objeto con lo que el guion usa. Nada de esto pasó por un navegador.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";
import vm from "node:vm";
import { WEB } from "../pruebas/cargar-real";
import type { RedConectable } from "./estados-de-conexion";
import { paginaParaAbrir } from "./paginas-del-viaje";

const GUION = readFileSync(path.join(WEB, "public", "conectar", "viaje.js"), "utf8");
const BOLETO = `${"Ab-_9".repeat(8)}xyz`;
const TIENDA = { red: "instagram", tienda: "Panadería <b>Ana</b>", usuario: "panaderia-ana", desde: "1 de marzo de 2026", destino: "https://www.facebook.com/dialog/oauth?state=x" };

interface Elemento {
  etiqueta: string; id: string; hidden: boolean; textContent: string; href?: string;
  dataset: Record<string, string>; seccion: string; enfocado: number;
  focus(): void; addEventListener(evento: string, alPasar: () => void): void; tocar(): void;
}

/** Los elementos que el guion puede buscar, tomados del HTML que manda el servidor. */
function elementosDe(html: string): Elemento[] {
  const elementos: Elemento[] = [];
  let seccion = "";
  for (const [, etiqueta = "", atributos = ""] of html.replace(/<noscript>[\s\S]*?<\/noscript>/g, "").matchAll(/<([a-z][a-z0-9]*)((?:\s[^>]*)?)>/g)) {
    const de = (nombre: string) => new RegExp(`\\s${nombre}="([^"]*)"`).exec(atributos)?.[1];
    if (etiqueta === "section") seccion = de("id") ?? "";
    const oyentes: Array<() => void> = [];
    const elemento: Elemento = {
      etiqueta, id: de("id") ?? "", hidden: /\shidden(?=\s|$)/.test(atributos), textContent: "", href: de("href"),
      dataset: { ...(de("data-dato") ? { dato: de("data-dato")! } : {}), ...(de("data-red") ? { red: de("data-red")! } : {}) },
      seccion, enfocado: 0,
      focus() { elemento.enfocado += 1; },
      addEventListener(evento, alPasar) { if (evento === "click") oyentes.push(alPasar); },
      tocar() { for (const oyente of oyentes) oyente(); },
    };
    elementos.push(elemento);
  }
  return elementos;
}

type Contesta = (cuerpo: string) => Response | Promise<Response>;
const conTienda = (cambios: object = {}): Contesta => () => Response.json({ ...TIENDA, ...cambios });

async function abrir({ red = "instagram", fragmento = `#boleto=${BOLETO}`, consulta = "", contesta = conTienda() }: { red?: RedConectable; fragmento?: string; consulta?: string; contesta?: Contesta } = {}) {
  const elementos = elementosDe(paginaParaAbrir({ red, vicino: "https://vicinomarket.com" }));
  const pedidos: Array<{ url: string; opciones: RequestInit; barra: string }> = [];
  const location = { pathname: `/conectar/${red}`, search: consulta, hash: fragmento };
  const barra = () => location.pathname + location.search + location.hash;
  const consola: unknown[] = [];
  const buscar = (selector: string): Elemento[] => {
    const [, id, etiqueta] = /^#([\w-]+) ([a-z0-9]+)$/.exec(selector) ?? [];
    if (id) return elementos.filter((e) => e.seccion === id && e.etiqueta === etiqueta);
    const [, dato] = /^\[data-dato="(\w+)"\]$/.exec(selector) ?? [];
    if (dato) return elementos.filter((e) => e.dataset.dato === dato);
    if (selector === "section") return elementos.filter((e) => e.etiqueta === "section");
    throw new Error(`El guion busca ${selector}: agrégalo a este DOM fingido`);
  };
  const anotar = (...que: unknown[]) => { consola.push(que); };
  vm.runInNewContext(GUION, {
    location,
    history: {
      replaceState: (_estado: unknown, _titulo: string, url: string) => {
        const [, pathname = "", search = "", hash = ""] = /^([^?#]*)(\?[^#]*)?(#.*)?$/.exec(url) ?? [];
        Object.assign(location, { pathname, search, hash });
      },
    },
    document: {
      getElementById: (id: string) => elementos.find((e) => e.id === id) ?? null,
      querySelector: (selector: string) => buscar(selector)[0] ?? null,
      querySelectorAll: (selector: string) => buscar(selector),
    },
    fetch: async (url: string, opciones: RequestInit) => {
      pedidos.push({ url, opciones, barra: barra() });
      return contesta(String(opciones.body));
    },
    AbortController, setTimeout, clearTimeout,
    console: { log: anotar, warn: anotar, error: anotar, info: anotar },
  });
  const asentar = async () => { for (let i = 0; i < 20; i++) await new Promise<void>((seguir) => setImmediate(seguir)); };
  await asentar();
  const uno = (id: string) => elementos.find((e) => e.id === id)!;
  return {
    uno, pedidos, consola, asentar, barra,
    seVe: () => elementos.filter((e) => e.etiqueta === "section" && !e.hidden).map((e) => e.id),
    dato: (nombre: string) => elementos.filter((e) => e.dataset.dato === nombre).map((e) => e.textContent),
    conFoco: () => elementos.filter((e) => e.enfocado > 0).map((e) => `${e.seccion} ${e.etiqueta}`),
  };
}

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
  assert.doesNotMatch(GUION, /Storage|document\.cookie|indexedDB|pushState|innerHTML|insertAdjacentHTML|eval\(/);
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

test("lo lee un Safari 15.4 tal como está, sin compilar", () => {
  const requireWeb = createRequire(path.join(WEB, "package.json"));
  const { transformSync } = requireWeb(requireWeb.resolve("esbuild", { paths: [requireWeb.resolve("tsx")] })) as {
    transformSync(codigo: string, opciones: { target: string }): { code: string };
  };
  // Si algo fuera más nuevo, esbuild lo reescribiría para ese navegador.
  assert.equal(transformSync(GUION, { target: "safari15.4" }).code, transformSync(GUION, { target: "esnext" }).code);
  assert.doesNotMatch(GUION, /AbortSignal\.(?:any|timeout)|toSorted|requestSubmit|replaceChildren|structuredClone|\(\?<[=!]/);
});
