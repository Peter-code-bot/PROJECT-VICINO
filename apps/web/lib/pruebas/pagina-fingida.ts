/**
 * Una página de conectar.vicinomarket.com con sus guiones de public/conectar, sin navegador.
 *
 * No hay jsdom en el repo: cada etiqueta del HTML que manda el servidor es un objeto con lo
 * que esos guiones usan, y buscar algo que aquí no esté truena. Nada de esto pasó por un
 * navegador.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import vm from "node:vm";
import { WEB } from "./cargar-real";

export const leerGuion = (nombre: string): string => readFileSync(path.join(WEB, "public", "conectar", nombre), "utf8");

export interface Elemento {
  etiqueta: string;
  id: string;
  hidden: boolean;
  textContent: string;
  href?: string;
  dataset: Record<string, string>;
  /** El `id` de la sección en la que está. */
  seccion: string;
  enfocado: number;
  focus(): void;
  addEventListener(evento: string, alPasar: () => void): void;
  tocar(): void;
}

/** Lo que un guion agrega a la página para traer otro. */
export interface GuionPuesto {
  etiqueta: string;
  src?: string;
  async?: boolean;
  crossOrigin?: string;
  onerror?: () => void;
}

type Contesta = (cuerpo: string, url: string) => Response | Promise<Response>;
interface Pedido { url: string; opciones: RequestInit; barra: string }

interface LoQueSeAbre {
  html: string;
  guiones: readonly string[];
  direccion: string;
  contesta: Contesta;
}

export interface PaginaFingida {
  uno(id: string): Elemento;
  todos: readonly Elemento[];
  pedidos: Pedido[];
  consola: unknown[];
  /** Los guiones que se pidieron a otro sitio, en orden. */
  puestos: GuionPuesto[];
  /** A dónde se fue la página, si se fue. */
  destinos: string[];
  /** Su `window`: lo que ponga aquí un guion de fuera es lo que ven los de la página. */
  ventana: Record<string, unknown>;
  barra(): string;
  asentar(): Promise<void>;
  /** Corre los relojes de la página hasta ese momento. */
  avanzar(ms: number): Promise<void>;
  /** Pasa ese tiempo con la página en segundo plano: la hora cambia y sus relojes todavía no suenan. */
  enSegundoPlano(ms: number): void;
  /** Lo que le llega a la página desde otra ventana. */
  avisar(origin: string, data: unknown): void;
  seVe(): string[];
  dato(nombre: string): string[];
  conFoco(): string[];
}

const enCamello = (nombre: string): string => nombre.replace(/-([a-z])/g, (_, letra: string) => letra.toUpperCase());

function elementosDe(html: string): Elemento[] {
  const elementos: Elemento[] = [];
  let seccion = "";
  for (const [, etiqueta = "", atributos = ""] of html.replace(/<noscript>[\s\S]*?<\/noscript>/g, "").matchAll(/<([a-z][a-z0-9]*)((?:\s[^>]*)?)>/g)) {
    const de = (nombre: string) => new RegExp(`\\s${nombre}="([^"]*)"`).exec(atributos)?.[1];
    if (etiqueta === "section") seccion = de("id") ?? "";
    const oyentes: Array<() => void> = [];
    const elemento: Elemento = {
      etiqueta, id: de("id") ?? "", hidden: /\shidden(?=\s|$)/.test(atributos), textContent: "", href: de("href"),
      dataset: Object.fromEntries([...atributos.matchAll(/\sdata-([a-z-]+)="([^"]*)"/g)].map(([, nombre = "", valor = ""]) => [enCamello(nombre), valor])),
      seccion, enfocado: 0,
      focus() { elemento.enfocado += 1; },
      addEventListener(evento, alPasar) { if (evento === "click") oyentes.push(alPasar); },
      // Uno escondido no se puede tocar.
      tocar() { assert.equal(elemento.hidden, false, `#${elemento.id} no se ve`); for (const oyente of oyentes) oyente(); },
    };
    elementos.push(elemento);
  }
  return elementos;
}

function buscarEn(elementos: readonly Elemento[], selector: string): Elemento[] {
  const [, id, etiqueta] = /^#([\w-]+) ([a-z0-9]+)$/.exec(selector) ?? [];
  if (id) return elementos.filter((e) => e.seccion === id && e.etiqueta === etiqueta);
  const [, dato] = /^\[data-dato="(\w+)"\]$/.exec(selector) ?? [];
  if (dato) return elementos.filter((e) => e.dataset.dato === dato);
  if (selector === "section") return elementos.filter((e) => e.etiqueta === "section");
  if (selector === "[data-paso], [data-errores]") return elementos.filter((e) => e.dataset.paso !== undefined || e.dataset.errores !== undefined);
  throw new Error(`Un guion busca ${selector}: agrégalo a este DOM fingido`);
}

interface Relojes {
  poner(alSonar: () => void, ms: number): number;
  quitar(cual: number | undefined): void;
  avanzar(ms: number): void;
  sinSonar(ms: number): void;
  ahora(): number;
}

/** Los relojes de la página, y su hora. No corren solos. */
function relojes(): Relojes {
  const puestos = new Map<number, { alSonar: () => void; cuando: number }>();
  let ahora = 0;
  let siguiente = 1;
  return {
    poner(alSonar, ms) { puestos.set(siguiente, { alSonar, cuando: ahora + ms }); return siguiente++; },
    quitar(cual) { if (cual !== undefined) puestos.delete(cual); },
    avanzar(ms) {
      ahora += ms;
      for (const [cual, { alSonar, cuando }] of [...puestos].sort(([, a], [, b]) => a.cuando - b.cuando)) {
        if (cuando > ahora || !puestos.delete(cual)) continue;
        alSonar();
      }
    },
    sinSonar(ms) { ahora += ms; },
    ahora: () => ahora,
  };
}

export async function abrirPagina({ html, guiones, direccion, contesta }: LoQueSeAbre): Promise<PaginaFingida> {
  const elementos = elementosDe(html);
  const { pathname, search, hash } = new URL(direccion, "https://conectar.vicinomarket.com");
  const destinos: string[] = [];
  const location = { pathname, search, hash, replace: (url: string) => { destinos.push(url); } };
  const barra = () => location.pathname + location.search + location.hash;
  const pedidos: Pedido[] = [];
  const consola: unknown[] = [];
  const puestos: GuionPuesto[] = [];
  const reloj = relojes();
  const anotar = (...que: unknown[]) => { consola.push(que); };
  const documento = new EventTarget();
  const deLaVentana: Array<(mensaje: { origin: string; data: unknown }) => void> = [];

  const ventana: Record<string, unknown> = {
    location,
    history: {
      replaceState: (_estado: unknown, _titulo: string, url: string) => {
        const [, ruta = "", consulta = "", fragmento = ""] = /^([^?#]*)(\?[^#]*)?(#.*)?$/.exec(url) ?? [];
        Object.assign(location, { pathname: ruta, search: consulta, hash: fragmento });
      },
    },
    document: {
      getElementById: (id: string) => elementos.find((e) => e.id === id) ?? null,
      querySelector: (selector: string) => buscarEn(elementos, selector)[0] ?? null,
      querySelectorAll: (selector: string) => buscarEn(elementos, selector),
      createElement: (etiqueta: string): GuionPuesto => ({ etiqueta }),
      head: { appendChild: (guion: GuionPuesto) => { puestos.push(guion); } },
      addEventListener: documento.addEventListener.bind(documento),
      dispatchEvent: documento.dispatchEvent.bind(documento),
    },
    addEventListener: (evento: string, alPasar: (mensaje: { origin: string; data: unknown }) => void) => { if (evento === "message") deLaVentana.push(alPasar); },
    fetch: async (url: string, opciones: RequestInit) => {
      pedidos.push({ url, opciones, barra: barra() });
      const cortada = new Promise<never>((_, falla) => { opciones.signal?.addEventListener("abort", () => falla(opciones.signal!.reason as Error)); });
      return Promise.race([contesta(String(opciones.body), url), cortada]);
    },
    AbortController, CustomEvent,
    setTimeout: reloj.poner, clearTimeout: reloj.quitar, Date: { now: reloj.ahora },
    console: { log: anotar, warn: anotar, error: anotar, info: anotar },
  };
  ventana.window = ventana;
  vm.createContext(ventana);
  for (const guion of guiones) vm.runInContext(leerGuion(guion), ventana);

  const asentar = async () => { for (let i = 0; i < 20; i++) await new Promise<void>((seguir) => setImmediate(seguir)); };
  await asentar();
  return {
    todos: elementos, pedidos, consola, puestos, destinos, ventana, barra, asentar,
    uno: (id) => elementos.find((e) => e.id === id) ?? assert.fail(`no hay #${id}`),
    avanzar: async (ms) => { reloj.avanzar(ms); await asentar(); },
    enSegundoPlano: reloj.sinSonar,
    avisar: (origin, data) => { for (const oyente of deLaVentana) oyente({ origin, data }); },
    seVe: () => elementos.filter((e) => e.etiqueta === "section" && !e.hidden).map((e) => e.id),
    dato: (nombre) => elementos.filter((e) => e.dataset.dato === nombre).map((e) => e.textContent),
    conFoco: () => elementos.filter((e) => e.enfocado > 0).map((e) => `${e.seccion} ${e.etiqueta}`),
  };
}

/** Van sueltos y sin compilar: si algo fuera más nuevo que ese navegador, esbuild lo reescribiría. */
export function loLeeSafari154(guion: string): void {
  const requireWeb = createRequire(path.join(WEB, "package.json"));
  const { transformSync } = requireWeb(requireWeb.resolve("esbuild", { paths: [requireWeb.resolve("tsx")] })) as {
    transformSync(codigo: string, opciones: { target: string }): { code: string };
  };
  assert.equal(transformSync(guion, { target: "safari15.4" }).code, transformSync(guion, { target: "esnext" }).code);
  // Lo que esbuild deja pasar porque no es sintaxis.
  assert.doesNotMatch(guion, /AbortSignal\.(?:any|timeout)|toSorted|findLast|requestSubmit|replaceChildren|structuredClone|\(\?<[=!]/);
}

/** Ni guardar nada, ni volver HTML lo que llega. */
export const LO_QUE_NO_USAN = /Storage|document\.cookie|indexedDB|pushState|innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|console\./;
