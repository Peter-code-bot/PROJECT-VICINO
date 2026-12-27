/**
 * Las cuatro páginas de los textos legales, con textos inventados: la que vale hoy y la que
 * viene, de cada documento. Ninguna pide sesión.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cargarReal, sentryEspia } from "../../lib/pruebas/cargar-real";
import { crearSupabaseFalso, type Fila } from "../../lib/pruebas/supabase-falso";
import { cambioAnunciado, conTextosLegales } from "../../lib/pruebas/textos-legales";
import type { PropsDePaginaLegal } from "./pagina-legal";

type Pagina = { default: (props: PropsDePaginaLegal) => Promise<ReactNode>; metadata: { robots?: object } };
type Ruta = "terminos" | "terminos/proximos" | "privacidad" | "privacidad/proxima";

class Redireccion extends Error {
  constructor(readonly destino: string) {
    super(`redirect ${destino}`);
  }
}

interface Base {
  /** Las que ya valen, de la más nueva a la más vieja. `null`: la base no contesta. */
  vigentes?: string[] | null;
  anunciados?: Fila[];
  web?: { terminos: string[]; aviso: string[] };
}

/** El HTML de la página, o adónde manda. */
async function abrir(ruta: Ruta, { vigentes = [], anunciados = [], web = { terminos: ["7.1", "7.2"], aviso: ["8.4", "8.5"] } }: Base, version?: string | string[]) {
  const { cliente } = crearSupabaseFalso({
    usuario: null,
    tablas: { legal_documents: (vigentes ?? []).map((vigente) => ({ documento: ruta.startsWith("terminos") ? "terminos" : "aviso", version: vigente })) },
    ...(vigentes === null && { errores: { legal_documents: { status: 500, body: { message: "se cortó" } } } }),
    rpc: { avisos_legales_pendientes: () => ({ status: 200, body: anunciados }) },
  });
  const pagina = await cargarReal<Pagina>(`app/(marketplace)/${ruta}/page.tsx`, {
    stubs: {
      ...conTextosLegales(web),
      "@sentry/nextjs": sentryEspia(),
      "@/lib/supabase/server": { createClient: async () => cliente },
      "next/navigation": { redirect: (destino: string) => { throw new Redireccion(destino); } },
    },
  });
  try {
    return renderToStaticMarkup(await pagina.default({ searchParams: Promise.resolve({ version }) }));
  } catch (error) {
    if (error instanceof Redireccion) return `-> ${error.destino}`;
    throw error;
  }
}

const enlaces = (html: string) => [...html.matchAll(/<a [^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>/g)].map(([, href, texto]) => `${texto}: ${href}`);
const titulos = (html: string) => [...html.matchAll(/<h1[^>]*>([^<]+)<\/h1>/g)].map(([, texto]) => texto);

const CAMBIO_DE_TERMINOS = cambioAnunciado("terminos", "7.2", "2030-01-26T06:00:00+00:00");
const CAMBIO_DEL_AVISO = cambioAnunciado("aviso", "8.5", "2030-02-10T06:00:00+00:00");

test("sin cambios anunciados, cada página enseña el que vale y nada más", async () => {
  const terminos = await abrir("terminos", { vigentes: ["7.1"] });
  assert.match(terminos, /Texto de terminos 7\.1: versión 7\.1, fecha de la 7\.1/);
  assert.deepEqual([titulos(terminos), enlaces(terminos)], [["Términos y Condiciones de Uso"], []]);
  const aviso = await abrir("privacidad", { vigentes: ["8.4"] });
  assert.match(aviso, /Texto de aviso 8\.4: versión 8\.4/);
  assert.deepEqual([titulos(aviso), enlaces(aviso)], [["Aviso de Privacidad Integral"], []]);
});

test("mientras se anuncia, el que viene tiene su dirección, dice desde qué día vale y lleva al actual", async () => {
  const base = { vigentes: ["7.1"], anunciados: [CAMBIO_DE_TERMINOS, CAMBIO_DEL_AVISO] };
  const terminos = await abrir("terminos/proximos", base);
  assert.match(terminos, /Texto de terminos 7\.2/);
  assert.match(terminos, /Este texto empieza a valer el 26 de enero de 2030\./);
  assert.ok(terminos.indexOf("empieza a valer") < terminos.indexOf("<h1"), "lo dice arriba");
  assert.deepEqual(enlaces(terminos), ["Leer el actual: /terminos"]);

  const aviso = await abrir("privacidad/proxima", base);
  assert.match(aviso, /Texto de aviso 8\.5/);
  assert.match(aviso, /el 10 de febrero de 2030\./);
  assert.deepEqual(enlaces(aviso), ["Leer el actual: /privacidad"]);
});

test("el que viene no sale en los buscadores: ahí tiene que aparecer el que vale", async () => {
  const robots = async (ruta: Ruta) => (await cargarReal<Pagina>(`app/(marketplace)/${ruta}/page.tsx`, { stubs: { "@sentry/nextjs": sentryEspia() } })).metadata.robots;
  for (const ruta of ["terminos/proximos", "privacidad/proxima"] as const) assert.deepEqual(await robots(ruta), { index: false });
  for (const ruta of ["terminos", "privacidad"] as const) assert.equal(await robots(ruta), undefined);
});

test("el que vale sigue siendo el que vale, y dice que viene otro", async () => {
  const html = await abrir("terminos", { vigentes: ["7.1"], anunciados: [CAMBIO_DE_TERMINOS] });
  assert.match(html, /Texto de terminos 7\.1/);
  assert.match(html, /El 26 de enero de 2030 empieza a valer un texto nuevo\./);
  assert.deepEqual(enlaces(html), ["Leer el que viene: /terminos/proximos"]);
  // El cambio del otro documento no se anuncia aquí.
  assert.deepEqual(enlaces(await abrir("terminos", { vigentes: ["7.1"], anunciados: [CAMBIO_DEL_AVISO] })), []);
});

test("llegado el día, la dirección de siempre enseña el nuevo y la del que viene lleva ahí", async () => {
  assert.match(await abrir("terminos", { vigentes: ["7.2", "7.1"] }), /Texto de terminos 7\.2/);
  assert.equal(await abrir("terminos/proximos", { vigentes: ["7.2", "7.1"] }), "-> /terminos");
  assert.equal(await abrir("privacidad/proxima", { vigentes: ["8.4"] }), "-> /privacidad");
});

test("si esta web todavía no tiene el texto que viene, lleva al que vale", async () => {
  const web = { terminos: ["7.1"], aviso: ["8.4"] };
  assert.equal(await abrir("terminos/proximos", { vigentes: ["7.1"], anunciados: [CAMBIO_DE_TERMINOS], web }), "-> /terminos");
  // Y el que vale no ofrece uno que no se puede abrir.
  assert.deepEqual(enlaces(await abrir("terminos", { vigentes: ["7.1"], anunciados: [CAMBIO_DE_TERMINOS], web })), []);
});

test("el día que se lee es el de la Ciudad de México, vaya en la hora que vaya el servidor", async () => {
  const html = await abrir("terminos/proximos", { anunciados: [cambioAnunciado("terminos", "7.2", "2030-01-26T05:59:59+00:00")] });
  assert.match(html, /empieza a valer el 25 de enero de 2030/);
});

test("con ?version= sale ese texto exacto; si no es el que vale, lo dice", async () => {
  const vigente = await abrir("terminos", { vigentes: ["7.2", "7.1"] }, "7.2");
  assert.match(vigente, /Texto de terminos 7\.2/);
  assert.deepEqual(enlaces(vigente), []);
  for (const [vigentes, version] of [[["7.2", "7.1"], "7.1"], [["7.1"], "7.2"]] as const) {
    const html = await abrir("terminos", { vigentes: [...vigentes] }, version);
    assert.match(html, new RegExp(`Texto de terminos ${version.replace(".", "\\.")}`));
    assert.match(html, /Este texto no es el que vale hoy\./);
    assert.deepEqual(enlaces(html), ["Leer el actual: /terminos"]);
  }
  // Una que no existe, repetida o vacía: el que vale.
  for (const rara of ["0.0", "", "../../secreto", ["7.1", "7.2"]]) assert.match(await abrir("terminos", { vigentes: ["7.2"] }, rara), /Texto de terminos 7\.2/);
});

test("si la base no contesta, sale el texto pedido o el que ya estaba publicado, sin decir lo que no sabe", async () => {
  const pedido = await abrir("terminos", { vigentes: null }, "7.2");
  assert.match(pedido, /Texto de terminos 7\.2/);
  assert.doesNotMatch(pedido, /no es el que vale hoy/);
  assert.match(await abrir("terminos", { vigentes: null }), /Texto de terminos 7\.1/);
});

test("con dos cambios del mismo documento, cada uno se abre por su versión", async () => {
  const anunciados = [CAMBIO_DE_TERMINOS, cambioAnunciado("terminos", "7.3", "2030-03-15T06:00:00+00:00")];
  const web = { terminos: ["7.1", "7.2", "7.3"], aviso: ["8.4"] };
  assert.match(await abrir("terminos/proximos", { anunciados, web }), /Texto de terminos 7\.2/);
  const segundo = await abrir("terminos/proximos", { anunciados, web }, "7.3");
  assert.match(segundo, /Texto de terminos 7\.3/);
  assert.match(segundo, /el 15 de marzo de 2030/);
  assert.equal(await abrir("terminos/proximos", { anunciados, web }, "7.1"), "-> /terminos");
});
