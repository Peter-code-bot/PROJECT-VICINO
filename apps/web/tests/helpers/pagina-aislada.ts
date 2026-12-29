/**
 * Una página con componentes reales y el CSS de la app, sin servidor, sin cuentas, sin red y sin .env: lo que comparten
 * publicar-con-fotos-isolated.spec.ts y citas-isolated.spec.ts.
 *
 * Se abre como https, y no con setContent: fuera de un sitio seguro el navegador no da crypto.randomUUID ni
 * localStorage, y los formularios los usan. Nada sale a la red: el sitio lo contesta la propia prueba.
 */
import { createRequire } from "node:module";
import path from "node:path";
import type { Page } from "@playwright/test";
import { compilarEstilos, DOCUMENTO } from "./recortador-pagina";

const web = path.resolve(__dirname, "..", "..");
const requireLocal = createRequire(path.join(web, "package.json"));

const SITIO = "https://vicino.test";

/** Lo de Next que casi cualquier pantalla importa. */
const DE_NEXT: Record<string, string> = {
  "next/link": "export default function Link({ prefetch, scroll, replace, ...props }) { return <a {...props} />; }",
  "next/image": "export default function Image({ fill, priority, unoptimized, loader, quality, ...props }) { return <img {...props} />; }",
  "next/navigation": `
    export const usePathname = () => window.location.pathname;
    export const useRouter = () => ({ push() {}, replace() {}, refresh() {}, back() {}, prefetch() {} });
    export const useSearchParams = () => new URLSearchParams();
    export const redirect = () => {};`,
  // Como next/dynamic con ssr: false: el componente sale cuando llega su archivo.
  "next/dynamic": `
    import { useEffect, useState } from "react";
    export default function dynamic(cargar) {
      return function Diferido(props) {
        const [Componente, setComponente] = useState(null);
        useEffect(() => {
          let montado = true;
          cargar().then((modulo) => { if (montado) setComponente(() => modulo.default ?? modulo); });
          return () => { montado = false; };
        }, []);
        return Componente ? <Componente {...props} /> : null;
      };
    }`,
};

interface Esbuild {
  build(opciones: object): Promise<{ outputFiles: Array<{ text: string }> }>;
}
interface Constructor {
  onResolve(filtro: object, cb: (args: { path: string }) => object | undefined): void;
  onLoad(filtro: object, cb: (args: { path: string }) => object): void;
}

export interface PaginaAislada {
  script: string;
  estilos: string;
}

/** `sustitutos`, por el nombre con que se importa cada módulo: lo que en la app toca un servidor. */
export async function empaquetarPagina(entrada: string, sustitutos: Record<string, string>): Promise<string> {
  const cambiados: Record<string, string> = { ...DE_NEXT, ...sustitutos };
  const esbuild = requireLocal(requireLocal.resolve("esbuild", { paths: [requireLocal.resolve("tsx")] })) as Esbuild;
  const { outputFiles } = await esbuild.build({
    stdin: { contents: entrada, resolveDir: web, loader: "tsx" },
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    jsx: "automatic",
    tsconfig: path.join(web, "tsconfig.json"),
    define: { "process.env": "{}", "process.env.NODE_ENV": '"production"' },
    plugins: [
      {
        name: "sustitutos",
        setup(build: Constructor) {
          build.onResolve({ filter: /.*/ }, ({ path: modulo }) =>
            Object.hasOwn(cambiados, modulo) ? { path: modulo, namespace: "sustituto" } : undefined,
          );
          build.onLoad({ filter: /.*/, namespace: "sustituto" }, ({ path: modulo }) => ({
            contents: cambiados[modulo],
            loader: "jsx",
            resolveDir: web,
          }));
        },
      },
    ],
  });
  const codigo = outputFiles[0]?.text;
  if (!codigo) throw new Error("esbuild no produjo el script de la prueba");
  return codigo;
}

export async function prepararPaginaAislada(entrada: string, sustitutos: Record<string, string>): Promise<PaginaAislada> {
  const [script, estilos] = await Promise.all([empaquetarPagina(entrada, sustitutos), compilarEstilos()]);
  return { script, estilos };
}

/** La abre y devuelve lo que le pida a la red, que se corta: al final de cada prueba tiene que seguir vacío. */
export async function abrirPaginaAislada(page: Page, { script, estilos }: PaginaAislada): Promise<string[]> {
  const pedidos: string[] = [];
  await page.route("**/*", (ruta) => {
    const { origin, pathname } = new URL(ruta.request().url());
    if (origin === SITIO && pathname === "/") return ruta.fulfill({ contentType: "text/html; charset=utf-8", body: DOCUMENTO });
    if (origin === SITIO && pathname === "/pantalla.js") return ruta.fulfill({ contentType: "text/javascript; charset=utf-8", body: script });
    if (origin === SITIO && pathname === "/estilos.css") return ruta.fulfill({ contentType: "text/css; charset=utf-8", body: estilos });
    pedidos.push(ruta.request().url());
    return ruta.abort();
  });
  await page.goto(`${SITIO}/`);
  return pedidos;
}
