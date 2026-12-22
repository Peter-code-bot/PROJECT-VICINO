/**
 * El boton «Actualizar» de un aviso flotante, con el dialogo y los avisos de verdad.
 *
 * Un dialogo abierto apaga los toques de todo lo que queda fuera de el, y el aviso queda fuera: el primer toque solo
 * cerraba el dialogo. Las demas pruebas sustituyen los avisos, asi que ahi no se ve.
 */
import { expect, test, type Locator, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const web = path.resolve(__dirname, "..");
const requireLocal = createRequire(path.join(web, "package.json"));

const ENTRADA = `
  import { useState } from "react";
  import { createRoot } from "react-dom/client";
  import { Toaster } from "sonner";
  import { ConfirmarDialog } from "./components/comunidades/confirmar-dialog";
  import { avisarError } from "./lib/avisar-error";
  import { MENSAJE_OTRA_VERSION } from "./lib/sin-lanzar";

  function Pantalla() {
    const [abierto, setAbierto] = useState(true);
    return (
      <>
        <ConfirmarDialog open={abierto} onOpenChange={setAbierto} titulo="Sacar a Ana" cuerpo="" confirmar="Sacar"
          onConfirmar={() => avisarError(MENSAJE_OTRA_VERSION)} />
        <Toaster richColors position="bottom-center" />
      </>
    );
  }
  createRoot(document.getElementById("root")).render(<Pantalla />);
  window.otroAviso = () => avisarError("No se pudo guardar. Intenta de nuevo.");
`;

let script: string;
let estilos: string;

test.describe.configure({ timeout: 60_000 });
test.use({ hasTouch: true });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  const esbuild = requireLocal(requireLocal.resolve("esbuild", { paths: [requireLocal.resolve("tsx")] })) as {
    build: (opciones: object) => Promise<{ outputFiles: Array<{ text: string }> }>;
  };
  const { outputFiles } = await esbuild.build({
    stdin: { contents: ENTRADA, resolveDir: web, loader: "tsx" },
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    jsx: "automatic",
    tsconfig: path.join(web, "tsconfig.json"),
    define: { "process.env": "{}", "process.env.NODE_ENV": '"production"' },
  });
  const codigo = outputFiles[0]?.text;
  if (!codigo) throw new Error("esbuild no produjo el script de la prueba");
  script = codigo;

  // Con el CSS de la app: quien puede recibir el toque depende de el.
  const postcss = requireLocal(requireLocal.resolve("postcss", { paths: [requireLocal.resolve("@tailwindcss/postcss")] })) as (
    plugins: unknown[],
  ) => { process: (css: string, opciones: object) => Promise<{ css: string }> };
  const tailwind = requireLocal("@tailwindcss/postcss") as () => unknown;
  const hoja = path.join(web, "app/globals.css");
  estilos = (await postcss([tailwind()]).process(readFileSync(hoja, "utf8"), { from: hoja })).css;
});

/** Con el dialogo abierto y, fuera de el, el aviso que trae «Actualizar». Dice cuantas veces se cargo la pagina. */
async function abrirConAviso(page: Page): Promise<() => number> {
  let cargas = 0;
  page.on("load", () => (cargas += 1));
  const pagina = `<html lang="es"><head><style>${estilos}</style></head>
    <body><div id="root"></div><script src="/pantalla.js"></script></body></html>`;
  await page.route("**/*", (ruta) =>
    new URL(ruta.request().url()).pathname === "/pantalla.js"
      ? ruta.fulfill({ contentType: "text/javascript; charset=utf-8", body: script })
      : ruta.fulfill({ contentType: "text/html; charset=utf-8", body: pagina }),
  );
  await page.goto("http://vicino.test/");
  await page.getByRole("button", { name: "Sacar", exact: true }).tap();

  await expect(actualizar(page)).toHaveText("Actualizar");
  await expect(page.locator("[data-sonner-toast]")).toHaveAttribute("data-mounted", "true");
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(cargas).toBe(1);
  return () => cargas;
}

const actualizar = (page: Page): Locator => page.locator("[data-sonner-toast] [data-action]");

/** Donde esta el boton cuando los avisos ya no se mueven. */
async function centroDelBoton(page: Page): Promise<[number, number]> {
  await page.waitForTimeout(500);
  const caja = await actualizar(page).boundingBox();
  if (!caja) throw new Error("el boton del aviso no esta en la pantalla");
  return [caja.x + caja.width / 2, caja.y + caja.height / 2];
}

test("con un dialogo abierto, el primer toque en Actualizar vuelve a cargar la pagina", async ({ page }) => {
  const cargas = await abrirConAviso(page);
  // Un toque en ese punto, como el de una persona: `tap()` esperaria a que el boton se deje tocar.
  await page.touchscreen.tap(...(await centroDelBoton(page)));
  await expect.poll(cargas, { message: "la pagina se vuelve a cargar" }).toBe(2);
});

test("con un dialogo abierto, si otro aviso tapa el boton, un toque ahi no lo alcanza", async ({ page }) => {
  await abrirConAviso(page);
  // El de encima no recibe toques: con el dialogo abierto, pasan a lo que haya detras.
  await page.evaluate(() => (window as unknown as { otroAviso: () => void }).otroAviso());
  await expect(page.locator('[data-sonner-toast][data-front="true"]')).toHaveText("No se pudo guardar. Intenta de nuevo.");
  const recibe = await page.evaluate(
    ([x, y]) => document.elementFromPoint(x, y)?.closest("[data-sonner-toast]")?.textContent ?? null,
    await centroDelBoton(page),
  );
  expect(recibe).toBeNull();
});
