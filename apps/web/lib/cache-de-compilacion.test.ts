/**
 * Vercel conserva la caché de webpack entre despliegues, y webpack da por buena una librería mientras no
 * cambie su versión. Un parche de patches/ no la cambia: el 23-dic-2026 la CI, que compila desde cero, lo
 * llevaba, y lo publicado no.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { NextConfig } from "next";
import { WEB, cargarReal } from "./pruebas/cargar-real";

type Listo = (error?: Error | null, resultado?: { hasErrors(): boolean; toString(): string }) => void;
// El mismo que usa `next build`.
const { webpack } = createRequire(path.join(WEB, "package.json"))("next/dist/compiled/webpack/webpack") as {
  webpack(config: unknown): { run(listo: Listo): void; close(listo: Listo): void };
};

/** Compila `web` con la caché como la pone Next y con lo que le cambia next.config.ts. */
async function compilar(web: string): Promise<string> {
  const sinCambios = () => (config: unknown) => config;
  let carpeta = WEB; // al cargarse, next.config.ts lee archivos de la app
  const { default: config } = await cargarReal<{ default: NextConfig }>("next.config.ts", {
    stubs: {
      "@sentry/nextjs": { withSentryConfig: (recibida: unknown) => recibida },
      "@ducanh2912/next-pwa": { default: sinCambios },
      "@next/bundle-analyzer": { default: sinCambios },
    },
    globales: { process: Object.create(process, { cwd: { value: () => carpeta } }) },
  });
  carpeta = web;
  const compilador = webpack(config.webpack?.({
    mode: "none",
    context: web,
    entry: "./entrada.js",
    output: { path: path.join(web, "salida") },
    snapshot: { managedPaths: [/^(.+?[\\/]node_modules[\\/])/] },
    cache: {
      type: "filesystem",
      cacheDirectory: path.join(web, "cache"),
      buildDependencies: { config: [path.join(web, "next.config.ts")], defaultWebpack: [] },
    },
  }, {} as never));
  const resultado = await new Promise<Parameters<Listo>[1]>((bien, mal) => compilador.run((error, stats) => (error ? mal(error) : bien(stats))));
  // La caché se guarda al cerrar.
  await new Promise<void>((bien, mal) => compilador.close((error) => (error ? mal(error) : bien())));
  assert.ok(!resultado?.hasErrors(), String(resultado));
  return readFileSync(path.join(web, "salida/main.js"), "utf8");
}

test("un parche, otros navegadores u otra configuración compilan todo de nuevo aunque quede la caché de antes", async (t) => {
  const raiz = mkdtempSync(path.join(tmpdir(), "vicino-cache-"));
  t.after(() => rmSync(raiz, { recursive: true, force: true }));
  const web = path.join(raiz, "apps/web");
  const escribir = (archivo: string, texto: string) => {
    mkdirSync(path.dirname(path.join(raiz, archivo)), { recursive: true });
    writeFileSync(path.join(raiz, archivo), texto);
  };
  const libreria = (dice: string) => escribir("apps/web/node_modules/vidrio/index.js", `globalThis.vidrio = "${dice}";`);
  escribir("pnpm-lock.yaml", "patchedDependencies: {}");
  escribir("apps/web/package.json", "{}");
  escribir("apps/web/next.config.ts", "export default {};");
  escribir("apps/web/entrada.js", 'import "vidrio";');
  escribir("apps/web/node_modules/vidrio/package.json", '{ "name": "vidrio", "version": "1.0.0" }');

  libreria("original");
  assert.match(await compilar(web), /original/);

  // La caché está puesta: con la misma versión, webpack ni mira la librería.
  libreria("cambiada");
  assert.match(await compilar(web), /original/);

  for (const [archivo, texto] of [
    ["pnpm-lock.yaml", "patchedDependencies: { vidrio@1.0.0: { hash: abc } }"],
    ["apps/web/package.json", '{ "browserslist": ["ios_saf 15.4"] }'],
    ["apps/web/next.config.ts", "export default { env: {} };"],
  ] as const) {
    libreria(`tras cambiar ${archivo}`);
    escribir(archivo, texto);
    assert.ok((await compilar(web)).includes(`tras cambiar ${archivo}`), `cambiar ${archivo} no tiró la caché`);
  }
});
