/**
 * Lo que el telefono ya bajo sirve despues de una publicacion.
 *
 * Vercel pide cada archivo del codigo con ?dpl=<publicacion>. El service worker los guarda sin eso y los
 * buscaba por la direccion completa: nunca los encontraba, y cada publicacion bajaba otra vez todo el codigo.
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import type { PluginOptions } from "@ducanh2912/next-pwa";
import { WEB, cargarReal } from "../pruebas/cargar-real";

const SITIO = "https://vicinomarket.com";
const CODIGO = `${SITIO}/_next/static/chunks/7738-233f234d177311cf.js`;
const SIN_RED = `${SITIO}/offline.html`;
const GUARDADOS = new Set([CODIGO, SIN_RED]);

/** Las direcciones que workbox prueba contra lo guardado cuando la pagina pide `url`. */
type Variantes = (url: string, opciones?: Pick<NonNullable<PluginOptions["workboxOptions"]>, "ignoreURLParametersMatching">) => Iterable<string>;

/** Busca como el service worker: el codigo real de workbox con las opciones de next.config.ts. */
async function buscador(): Promise<(url: string) => string | undefined> {
  let opciones: PluginOptions = {};
  await cargarReal("next.config.ts", {
    stubs: {
      "@ducanh2912/next-pwa": { default: (o: PluginOptions) => { opciones = o; return (config: unknown) => config; } },
      "@sentry/nextjs": { withSentryConfig: (config: unknown) => config },
      "@next/bundle-analyzer": { default: () => (config: unknown) => config },
    },
  });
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
