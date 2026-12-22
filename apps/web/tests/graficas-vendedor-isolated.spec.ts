/**
 * Las dos graficas de «Estadisticas» de quien vende, pintadas en Chrome con el CSS de la app.
 *
 * recharts decide su tamano midiendo el hueco que le dan, y eso solo pasa en un navegador: las pruebas que lo montan
 * sin pantalla no ven si la grafica cabe, si sigue a la ventana ni si las barras miden lo que dicen. Se mira lo que ve
 * la persona, con datos inventados: que todo quede dentro, que cada barra vaya a escala y que el recuadro diga la cifra
 * de la barra tocada, tambien con dos productos del mismo titulo.
 */
import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const web = path.resolve(__dirname, "..");
const requireLocal = createRequire(path.join(web, "package.json"));

const DIAS = Array.from({ length: 30 }, (_, dia) => ({
  date: new Date(Date.UTC(2026, 10, 23 + dia)).toISOString().slice(0, 10),
  ventas: [0, 2, 1, 0, 5, 3, 0][dia % 7]!,
}));
const PRODUCTOS = [
  { id: "a", name: "Pan de muerto relleno de nata, caja de doce piezas", ventas: 12 },
  { id: "b", name: "Cemitas", ventas: 6 },
  { id: "c", name: "Cemitas", ventas: 3 },
];

const ENTRADA = `
  import { createRoot } from "react-dom/client";
  import { AnalyticsCharts } from "./app/seller/analytics/analytics-charts";
  createRoot(document.getElementById("root")).render(
    <main className="mx-auto max-w-4xl p-4"><div className="w-full min-w-0">
      <AnalyticsCharts dailyData={${JSON.stringify(DIAS)}} topProducts={${JSON.stringify(PRODUCTOS)}} />
    </div></main>,
  );
`;

let script: string;
let estilos: string;
let errores: string[] = [];

test.describe.configure({ timeout: 60_000 });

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
  const postcss = requireLocal(requireLocal.resolve("postcss", { paths: [requireLocal.resolve("@tailwindcss/postcss")] })) as (
    plugins: unknown[],
  ) => { process: (css: string, opciones: object) => Promise<{ css: string }> };
  const tailwind = requireLocal("@tailwindcss/postcss") as () => unknown;
  const hoja = path.join(web, "app/globals.css");
  estilos = (await postcss([tailwind()]).process(readFileSync(hoja, "utf8"), { from: hoja })).css;
});

test.beforeEach(async ({ page }) => {
  errores = [];
  page.on("console", (mensaje) => { if (["error", "warning"].includes(mensaje.type())) errores.push(mensaje.text()); });
  page.on("pageerror", (fallo) => errores.push(fallo.message));
  const pagina = `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <link rel="icon" href="data:,"><style>${estilos}</style></head><body><div id="root"></div><script src="/pantalla.js"></script></body></html>`;
  await page.route("**/*", (ruta) =>
    new URL(ruta.request().url()).pathname === "/pantalla.js"
      ? ruta.fulfill({ contentType: "text/javascript; charset=utf-8", body: script })
      : ruta.fulfill({ contentType: "text/html; charset=utf-8", body: pagina }),
  );
  await page.goto("http://vicino.test/");
});

test.afterEach(() => expect(errores, "sin errores ni avisos en la consola").toEqual([]));

/** Lo pintado, en pixeles de pantalla: cada grafica con su hueco, lo que se sale de ella y sus barras. */
const medir = (page: Page) =>
  page.evaluate(() => {
    const caja = (nodo: Element) => {
      const { left, top, right, bottom, width, height } = nodo.getBoundingClientRect();
      return { left, top, right, bottom, width, height };
    };
    const graficas = [...document.querySelectorAll(".h-64")].map((hueco) => {
      const svg = hueco.querySelector("svg.recharts-surface");
      const marco = caja(hueco);
      const fuera = svg
        ? [...svg.querySelectorAll("path, line, text, circle")]
            .map((nodo) => ({ que: nodo.tagName + " " + (nodo.textContent ?? ""), ...caja(nodo) }))
            .filter((uno) => uno.width + uno.height > 0)
            .filter((uno) => uno.left < marco.left - 1 || uno.right > marco.right + 1 || uno.top < marco.top - 1 || uno.bottom > marco.bottom + 1)
            .map(({ que }) => que)
        : ["no hay grafica"];
      return { hueco: marco, svg: svg ? caja(svg) : null, fuera };
    });
    const fechas = [...document.querySelectorAll(".recharts-surface")][0]?.querySelectorAll(".recharts-xAxis .recharts-cartesian-axis-tick-value");
    return {
      graficas,
      fechas: [...(fechas ?? [])].map((nodo) => ({ texto: nodo.textContent ?? "", ...caja(nodo) })),
      puntos: document.querySelectorAll(".recharts-line-dots circle, .recharts-line-dot").length,
      barras: [...document.querySelectorAll(".recharts-bar-rectangle path")].map(caja),
      // Del contenedor y no de la pagina: el hueco de la barra de desplazamiento cuenta en una y no en la otra.
      deMas: ((raiz) => raiz.scrollWidth - raiz.clientWidth)(document.getElementById("root")!),
    };
  });

type Medida = Awaited<ReturnType<typeof medir>>;

/** Las graficas entran animadas: se vuelve a mirar hasta que todo esta en su sitio. */
async function comprobar(page: Page): Promise<Medida> {
  let medida: Medida | undefined;
  await expect(async () => {
    const ahora = await medir(page);
    expect(ahora.graficas).toHaveLength(2);
    for (const { hueco, svg, fuera } of ahora.graficas) {
      expect(svg?.width, "la grafica llena su hueco a lo ancho").toBeCloseTo(hueco.width, 0);
      expect(svg?.height, "y a lo alto").toBeCloseTo(256, 0);
      expect(fuera, "nada se sale de la grafica").toEqual([]);
    }
    expect(ahora.deMas, "nada se sale de lado").toBe(0);
    expect(ahora.puntos, "un punto por dia").toBe(30);
    // Las barras van a escala: 12, 6 y 3 ventas.
    expect(ahora.barras).toHaveLength(3);
    const [doce, seis, tres] = ahora.barras.map(({ width }) => width) as [number, number, number];
    expect(doce, "la barra mas larga se nota").toBeGreaterThan(80);
    expect(Math.abs(seis / doce - 0.5), "6 ventas miden la mitad que 12").toBeLessThan(0.02);
    expect(Math.abs(tres / doce - 0.25), "3 ventas miden la cuarta parte").toBeLessThan(0.02);
    medida = ahora;
  }).toPass({ timeout: 10_000 });
  if (!medida) throw new Error("no se llego a medir las graficas");
  return medida;
}

test("las dos graficas caben, van a escala y siguen a la ventana", async ({ page }) => {
  const { fechas } = await comprobar(page);
  // Mes y dia, y ninguna fecha encima de la siguiente.
  expect(fechas.length).toBeGreaterThan(3);
  for (const { texto } of fechas) expect(texto).toMatch(/^\d\d-\d\d$/);
  for (const [lugar, fecha] of fechas.entries()) {
    if (lugar > 0) expect(fecha.left, `${fecha.texto} no pisa a la anterior`).toBeGreaterThanOrEqual(fechas[lugar - 1]!.right);
  }
  await page.setViewportSize({ width: 820, height: 700 });
  await comprobar(page);
  await page.setViewportSize({ width: 360, height: 640 });
  await comprobar(page);
});

test("el recuadro dice el producto y las ventas de la barra que se senala, aunque se llamen igual", async ({ page }) => {
  const { barras } = await comprobar(page);
  const recuadro = page.locator(".recharts-tooltip-wrapper").last();
  for (const [lugar, { name, ventas }] of PRODUCTOS.entries()) {
    const barra = barras[lugar]!;
    await page.mouse.move(barra.left + barra.width / 2, barra.top + barra.height / 2);
    await expect(recuadro).toBeVisible();
    await expect(recuadro).toContainText(name);
    await expect(recuadro).toContainText(`ventas : ${ventas}`);
  }
});
