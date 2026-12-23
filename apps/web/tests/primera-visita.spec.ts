/**
 * Lo que baja un telefono la primera vez que abre la app, medido en Chrome con la app compilada.
 *
 * El modo sin conexion pedia por adelantado el codigo de todas las pantallas y todo public/: unos 3.1 MB
 * que nadie habia pedido. Y como los pide sin el ?dpl= que lleva la pagina, lo que la pagina ya habia
 * bajado, tipografias incluidas, bajaba otra vez.
 *
 * Entre Chrome y la app hay un servidor de paso que apunta que se pidio y cuanto peso, corta la red
 * cuando se le dice y puede hacer de cuenta que hubo otra publicacion.
 */
import { createServer, request as pedir, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type Page } from "@playwright/test";

const APP = 4555;
const PUBLICACION = "dpl_uno";

interface Bajada { ruta: string; bytes: number; porDetras: boolean }

let paso: Server;
let sitio = "";
let bajadas: Bajada[] = [];
let cortada = false;
let publicacion = PUBLICACION;

test.beforeEach(async () => {
  bajadas = [];
  cortada = false;
  publicacion = PUBLICACION;
  paso = createServer((entrada, salida) => {
    if (cortada) return void entrada.socket.destroy();
    const esPagina = entrada.headers["sec-fetch-mode"] === "navigate";
    const ida = pedir(
      { port: APP, path: entrada.url?.replaceAll(publicacion, PUBLICACION), method: entrada.method,
        headers: { ...entrada.headers, host: `localhost:${APP}`, ...(esPagina && { "accept-encoding": "identity" }) } },
      (vuelta) => {
        const partes: Buffer[] = [];
        vuelta.on("data", (parte: Buffer) => partes.push(parte));
        vuelta.on("end", () => {
          let cuerpo = Buffer.concat(partes);
          bajadas.push({
            ruta: new URL(entrada.url ?? "/", "http://x").pathname, bytes: cuerpo.length,
            porDetras: entrada.headers.referer?.endsWith("/sw.js") ?? false,
          });
          if (esPagina) cuerpo = Buffer.from(cuerpo.toString().replaceAll(PUBLICACION, publicacion));
          const { "content-length": _, "transfer-encoding": __, ...cabeceras } = vuelta.headers;
          salida.writeHead(vuelta.statusCode ?? 502, cabeceras).end(cuerpo);
        });
      },
    );
    ida.on("error", () => entrada.socket.destroy());
    entrada.pipe(ida);
  });
  await new Promise<void>((listo) => paso.listen(0, listo));
  sitio = `http://localhost:${(paso.address() as AddressInfo).port}`;
});
test.afterEach(async () => {
  paso.closeAllConnections();
  await new Promise((listo) => paso.close(listo));
});

/** Abre y espera a que el modo sin conexion este puesto y ya no baje nada. */
async function abrir(page: Page, ruta = "/login") {
  await page.goto(sitio + ruta);
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  for (let antes = -1; antes !== bajadas.length;) {
    antes = bajadas.length;
    await page.waitForTimeout(1_500);
  }
}

const kB = (lista: Bajada[]) => Math.round(lista.reduce((suma, { bytes }) => suma + bytes, 0) / 1_000);
const repetidas = () => {
  const estaticas = bajadas.map(({ ruta }) => ruta).filter((ruta) => ruta.startsWith("/_next/static/"));
  return estaticas.filter((ruta, i) => estaticas.indexOf(ruta) !== i);
};

test("la primera visita solo baja lo que la pagina usa", async ({ page }) => {
  await abrir(page);
  const porDetras = bajadas.filter((bajada) => bajada.porDetras);
  const deLaPagina = bajadas.filter((bajada) => !bajada.porDetras);
  console.log(
    `[medida] pagina: ${deLaPagina.length} archivos, ${kB(deLaPagina)} kB. ` +
    `Por detras: ${porDetras.length} archivos, ${kB(porDetras)} kB. ` +
    `Repetidos: ${repetidas().length}, ${repetidas().filter((ruta) => ruta.endsWith(".woff2")).length} tipografias.`,
  );
  expect(deLaPagina.filter(({ ruta }) => ruta.endsWith(".js")).length, "la pagina tiene que traer su codigo").toBeGreaterThan(5);
  expect(kB(porDetras), "lo que se pide sin que nadie lo use").toBeLessThan(20);
  expect(repetidas()).toEqual([]);
});

test("sin red abre la pagina sin conexion", async ({ page }) => {
  await abrir(page);
  cortada = true;
  await page.goto(`${sitio}/terminos`);
  await expect(page.getByText(/sin conexión/i).first()).toBeVisible();
});

test("despues de otra publicacion no se vuelve a bajar lo que no cambio", async ({ page }) => {
  await abrir(page);
  await abrir(page);
  publicacion = "dpl_dos";
  bajadas = [];
  await abrir(page);
  expect(await page.content()).toContain("dpl_dos");
  expect(bajadas.map(({ ruta }) => ruta).filter((ruta) => ruta.startsWith("/_next/static/"))).toEqual([]);
});
