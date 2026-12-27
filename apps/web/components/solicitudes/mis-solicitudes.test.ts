/** Lo que se ve en «Mis solicitudes»: cada una con su estado, y algo que hacer cuando no hay o no cargó. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buscarElementos, cargarReal } from "../../lib/pruebas/cargar-real";
import { textoDe } from "../../lib/pruebas/pintar-cliente";
import type { MiSolicitud } from "../../lib/solicitudes/mis-solicitudes";

type Estado = ReturnType<typeof import("../../hooks/use-mis-solicitudes").useMisSolicitudes>;

const solicitud = (cambios: Partial<MiSolicitud> = {}): MiSolicitud => ({
  id: "s1", title: "Busco plomero", description: null, budget_estimated: null, categories: [], abierta: true, comoEsta: "Abierta hasta el 3 de enero", ofertas: 0, ...cambios,
});
const VENCIDA = solicitud({ id: "s2", title: "Busco una silla", abierta: false, comoEsta: "Venció el 12 de julio", ofertas: 1 });
const CERRADA = solicitud({ id: "s3", title: "Busco lonas", abierta: false, comoEsta: "Cerrada", ofertas: 3 });

async function pintar(estado: Partial<Estado>) {
  const sucesos: string[] = [];
  const suceso = (nombre: string) => () => { sucesos.push(nombre); };
  const { MisSolicitudes } = await cargarReal<typeof import("./mis-solicitudes")>("components/solicitudes/mis-solicitudes.tsx", {
    stubs: {
      "@/components/auth/auth-link": { default: ({ href, children }: { href: string; children: ReactNode }) => createElement("a", { href }, children) },
      "@/hooks/use-mis-solicitudes": {
        useMisSolicitudes: (): Estado => ({ solicitudes: null, hayMas: false, cargando: false, error: false, cargarMas: suceso("más"), reintentar: suceso("otra vez"), ...estado }),
      },
      "@/hooks/use-request-return-scroll": { useRequestReturnScroll: () => () => {} },
      "./volver-a-pedir": { VolverAPedir: ({ solicitud: { title } }: { solicitud: MiSolicitud }) => createElement("button", null, `Volver a pedir: ${title}`) },
    },
  });
  const props = { userId: "yo", revision: 0, fresh: false, onPedir: suceso("pedir"), onPublicada: suceso("publicada") };
  const html = renderToStaticMarkup(createElement(MisSolicitudes, props));
  // Los botones de los avisos viven un nivel abajo: se abre ese componente para tocarlos.
  const raiz = MisSolicitudes(props) as { type: unknown; props: object };
  const abierto = typeof raiz.type === "function" ? (raiz.type as (props: object) => unknown)(raiz.props) : raiz;
  const tocar = (nombre: string) => (buscarElementos(abierto, "button").find((boton) => textoDe(boton).trim() === nombre)!.props!.onClick as () => void)();
  return { html, texto: html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(), sucesos, tocar };
}

test("cada una dice cómo está y cuántas ofertas tiene, y abre su ficha", async () => {
  const { html, texto } = await pintar({ solicitudes: [solicitud(), VENCIDA, CERRADA] });
  for (const parte of ["Abierta hasta el 3 de enero · Sin ofertas", "Venció el 12 de julio · 1 oferta", "Cerrada · 3 ofertas"]) assert.ok(texto.includes(parte), texto);
  assert.deepEqual([...html.matchAll(/href="([^"]+)"/g)].map(([, href]) => href), ["s1", "s2", "s3"].map((id) => `/solicitudes/${id}?returnTo=%2F%3Ffeed%3Dsolicitudes%26tab%3Dmias`), "y de ahí se vuelve a esta lista");
});

test("«Volver a pedir» sale en las que ya no están abiertas, y solo en esas", async () => {
  const { html } = await pintar({ solicitudes: [solicitud(), VENCIDA, CERRADA] });
  assert.deepEqual([...html.matchAll(/<button>([^<]+)</g)].map(([, nombre]) => nombre), ["Volver a pedir: Busco una silla", "Volver a pedir: Busco lonas"]);
});

test("mientras carga, lo dice a quien no ve la pantalla", async () => {
  assert.match((await pintar({ cargando: true })).html, /role="status" aria-label="Cargando tus solicitudes"/);
});

test("si no cargó, lo dice y deja reintentar: no la enseña vacía", async () => {
  const { html, texto, sucesos, tocar } = await pintar({ error: true });
  assert.match(html, /role="alert"/);
  assert.equal(texto, "No pudimos cargar tus solicitudes. Reintentar");
  tocar("Reintentar");
  assert.deepEqual(sucesos, ["otra vez"]);
});

test("sin ninguna, dice qué va ahí y deja pedir algo", async () => {
  const { texto, sucesos, tocar } = await pintar({ solicitudes: [] });
  assert.equal(texto, "Todavía no has pedido nada. Aquí van a estar tus solicitudes, también las vencidas y las cerradas. Pedir algo");
  tocar("Pedir algo");
  assert.deepEqual(sucesos, ["pedir"]);
});

test("si hay más, se piden; mientras llegan el botón espera, y si fallan se avisa sin quitar las demás", async () => {
  const { texto, sucesos, tocar } = await pintar({ solicitudes: [CERRADA], hayMas: true });
  assert.match(texto, /Cargar más solicitudes$/);
  tocar("Cargar más solicitudes");
  assert.deepEqual(sucesos, ["más"]);
  assert.match((await pintar({ solicitudes: [CERRADA], hayMas: true, cargando: true })).html, /<button[^>]* disabled=""[^>]*>Cargando…</);
  const fallo = await pintar({ solicitudes: [CERRADA], hayMas: true, error: true });
  assert.match(fallo.texto, /Busco lonas.*No pudimos cargar tus solicitudes\. Reintentar$/);
  assert.doesNotMatch((await pintar({ solicitudes: [CERRADA] })).texto, /Cargar más/, "sin más, no se ofrece");
});
