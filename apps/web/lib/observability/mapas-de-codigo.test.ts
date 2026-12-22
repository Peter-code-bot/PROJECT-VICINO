/**
 * Que archivos del navegador manda el build a Sentry para poder leer un error.
 *
 * Por defecto, el SDK solo sube los mapas de static/chunks/app y pages. Un error
 * que pasa por un trozo compartido (static/chunks/1919-….js) llega entonces
 * minificado, y casi todos los scripts de la portada son compartidos.
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import type { SentryBuildOptions } from "@sentry/nextjs";
import { WEB, cargarReal } from "../pruebas/cargar-real";

const DIST = "/vicino/.next";

interface Subida {
  assets: string[];
  ignore: string[];
  filesToDeleteAfterUpload: string[];
}

interface Plugin {
  project?: string | string[];
  sourcemaps: Subida;
}

/** Lo que el SDK le pide a su plugin para el navegador, con nuestra configuracion. */
async function pluginDelNavegador(): Promise<Plugin> {
  let opciones: SentryBuildOptions = {};
  const sinCambios = () => (config: unknown) => config;
  await cargarReal("next.config.ts", {
    stubs: {
      "@sentry/nextjs": {
        withSentryConfig: (config: unknown, recibidas: SentryBuildOptions) => {
          opciones = recibidas;
          return config;
        },
      },
      "@ducanh2912/next-pwa": { default: sinCambios },
      "@next/bundle-analyzer": { default: sinCambios },
    },
  });
  // El SDK no exporta esta funcion; es la misma que usa su plugin de webpack.
  const requireWeb = createRequire(path.join(WEB, "package.json"));
  const sdk = path.dirname(requireWeb.resolve("@sentry/nextjs/package.json"));
  const { getBuildPluginOptions } = requireWeb(path.join(sdk, "build/cjs/config/getBuildPluginOptions.js")) as {
    getBuildPluginOptions(datos: Record<string, unknown>): Plugin;
  };
  return getBuildPluginOptions({
    sentryBuildOptions: opciones,
    releaseName: "prueba",
    distDirAbsPath: DIST,
    buildTool: "webpack-client",
    useRunAfterProductionCompileHook: false,
  });
}

const casa = (patrones: string[], archivo: string): boolean =>
  patrones.some((patron) => path.posix.matchesGlob(`${DIST}/${archivo}`, patron));

test("los trozos compartidos del navegador suben su mapa a Sentry", async () => {
  const { assets, ignore } = (await pluginDelNavegador()).sourcemaps;
  for (const archivo of [
    "static/chunks/1919-0123456789abcdef.js",
    "static/chunks/main-app-0123456789abcdef.js",
    "static/chunks/app/(marketplace)/chat/page-0123456789abcdef.js",
  ]) {
    assert.equal(casa(assets, archivo) && !casa(ignore, archivo), true, archivo);
  }
});

test("los mapas se borran del despliegue despues de subirlos", async () => {
  const { filesToDeleteAfterUpload } = (await pluginDelNavegador()).sourcemaps;
  assert.equal(casa(filesToDeleteAfterUpload, "static/chunks/1919-0123456789abcdef.js.map"), true);
});

test("los mapas suben a los dos proyectos que reciben errores de este codigo: la web y la app", async () => {
  const { project } = await pluginDelNavegador();
  assert.deepEqual([project].flat(), ["vicino-web", "capacitor"]);
});
