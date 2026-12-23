/**
 * Lo que el telefono ya bajo sirve despues de una publicacion.
 *
 * Vercel pide cada archivo del codigo con ?dpl=<publicacion>. El service worker los guarda sin eso y los
 * buscaba por la direccion completa: nunca los encontraba, y cada publicacion bajaba otra vez todo el codigo.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import type { PluginOptions } from "@ducanh2912/next-pwa";
import { WEB, cargarReal } from "../pruebas/cargar-real";

interface Regla {
  urlPattern: (peticion: { url: URL; sameOrigin: boolean; request: { mode: string; headers: Headers } }) => boolean;
  handler: string;
  options: { plugins?: { cacheKeyWillBeUsed?: (peticion: { request: { url: string } }) => Promise<string> }[] };
}

const SITIO = "https://vicinomarket.com";
const CODIGO = `${SITIO}/_next/static/chunks/7738-233f234d177311cf.js`;
const SIN_RED = `${SITIO}/offline.html`;
const GUARDADOS = new Set([CODIGO, SIN_RED]);

/** Las direcciones que workbox prueba contra lo guardado cuando la pagina pide `url`. */
type Variantes = (url: string, opciones?: Pick<NonNullable<PluginOptions["workboxOptions"]>, "ignoreURLParametersMatching">) => Iterable<string>;

/** Las opciones con que next.config.ts arma el service worker. */
async function opcionesDelServiceWorker(): Promise<PluginOptions> {
  let opciones: PluginOptions = {};
  await cargarReal("next.config.ts", {
    stubs: {
      "@ducanh2912/next-pwa": { default: (o: PluginOptions) => { opciones = o; return (config: unknown) => config; } },
      "@sentry/nextjs": { withSentryConfig: (config: unknown) => config },
      "@next/bundle-analyzer": { default: () => (config: unknown) => config },
    },
  });
  return opciones;
}

/** Busca como el service worker: el codigo real de workbox con las opciones de next.config.ts. */
async function buscador(): Promise<(url: string) => string | undefined> {
  const opciones = await opcionesDelServiceWorker();
  // El workbox que genera sw.js es el que trae next-pwa.
  const archivo = ["@ducanh2912/next-pwa", "workbox-build", "workbox-precaching/utils/generateURLVariations.js"].reduce(
    (desde, paquete) => createRequire(desde).resolve(paquete),
    path.join(WEB, "package.json"),
  );
  const { generateURLVariations } = await cargarReal<{ generateURLVariations: Variantes }>(path.relative(WEB, archivo), {
    globales: { self: {}, location: new URL(SITIO) },
  });
  // next-pwa pone su propia lista solo cuando next.config.ts no da ninguna, y es la misma de workbox.
  const { ignoreURLParametersMatching } = opciones.workboxOptions ?? {};
  return (url) => [...generateURLVariations(url, { ignoreURLParametersMatching })].find((variante) => GUARDADOS.has(variante));
}

test("un archivo ya guardado se encuentra, sea cual sea la publicacion que lo pide", async () => {
  const buscar = await buscador();
  for (const publicacion of ["dpl_8WnJRBsSHHPZRuPgwzKZc6wwua2s", "dpl_HeqKuBApKP4HnxCFqLPcAgAdLEMp"]) {
    assert.equal(buscar(`${CODIGO}?dpl=${publicacion}`), CODIGO, publicacion);
  }
});

test("no confunde archivos: otra huella u otro parametro van a la red", async () => {
  const buscar = await buscador();
  assert.equal(buscar(`${CODIGO.replace("233f", "9999")}?dpl=dpl_1`), undefined);
  assert.equal(buscar(`${CODIGO}?v=2`), undefined);
  assert.equal(buscar(`${CODIGO}?mi_dpl=1`), undefined);
});

test("los parametros de campana se siguen ignorando", async () => {
  const buscar = await buscador();
  assert.equal(buscar(`${SIN_RED}?utm_source=instagram&fbclid=x`), SIN_RED);
});

test("por adelantado solo baja la pagina sin conexion", async () => {
  const { workboxOptions } = await opcionesDelServiceWorker();
  const { additionalManifestEntries = [], exclude = [] } = workboxOptions as {
    additionalManifestEntries?: object[]; exclude?: ((archivo: { asset: { name: string } }) => boolean)[];
  };
  // La huella hace que un telefono baje la nueva cuando la pagina cambia.
  const revision = createHash("md5").update(readFileSync(path.join(WEB, "public/offline.html"))).digest("hex");
  assert.deepEqual(additionalManifestEntries, [{ url: "/offline.html", revision }]);
  for (const name of ["static/chunks/7738-233f234d177311cf.js", "static/css/a.css", "static/media/letra-s.p.woff2"]) {
    assert.ok(exclude.some((sobra) => sobra({ asset: { name } })), `${name} no se pide por adelantado`);
  }
});

test("el codigo se guarda al usarlo, una sola vez aunque cambie la publicacion", async () => {
  const { workboxOptions } = await opcionesDelServiceWorker();
  const reglas = (workboxOptions as { runtimeCaching: Regla[] }).runtimeCaching;
  // sw.js recibe las funciones como texto: aqui tambien, para que falle si usan algo de este archivo.
  const suelta = <F,>(funcion: F) => new Function(`return (${String(funcion)})`)() as F;
  const primera = (url: string) => reglas.find(({ urlPattern }) =>
    suelta(urlPattern)({ url: new URL(url), sameOrigin: true, request: { mode: "cors", headers: new Headers() } }));

  const regla = primera(CODIGO);
  assert.equal(regla?.handler, "CacheFirst");
  const clave = suelta(regla.options.plugins?.[0]?.cacheKeyWillBeUsed);
  assert.ok(clave);
  assert.equal(await clave({ request: { url: `${CODIGO}?dpl=dpl_1` } }), CODIGO);
  assert.equal(await clave({ request: { url: `${CODIGO}?v=2&dpl=dpl_1` } }), `${CODIGO}?v=2`);
  assert.notEqual(primera(`${SITIO}/api/session/perfil`)?.handler, "CacheFirst");
  assert.equal(primera(`${SITIO}/vendedor/1`), undefined);
});
