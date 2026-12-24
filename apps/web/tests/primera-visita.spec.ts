/**
 * Lo que baja un telefono la primera vez que abre la app, medido en Chrome con la app compilada.
 *
 * El modo sin conexion pedia por adelantado el codigo de todas las pantallas y todo public/: unos 3.1 MB
 * que nadie habia pedido. Y como los pide sin el ?dpl= que lleva la pagina, lo que la pagina ya habia
 * bajado, tipografias incluidas, bajaba otra vez.
 *
 * Y en Inicio, «Para ti» bajaba tambien el codigo de Siguiendo, Solicitudes y Comunidades.
 *
 * Entre Chrome y la app hay un servidor de paso que apunta que se pidio y cuanto peso, corta la red
 * cuando se le dice y puede hacer de cuenta que hubo otra publicacion.
 */
import { readFileSync } from "node:fs";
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
/** Lo que se detiene o se corta archivo por archivo. */
let pasa: (ruta: string) => boolean | Promise<boolean> = () => true;
let publicacion = PUBLICACION;

test.beforeEach(async () => {
  bajadas = [];
  cortada = false;
  pasa = () => true;
  publicacion = PUBLICACION;
  paso = createServer(async (entrada, salida) => {
    const ruta = decodeURIComponent(new URL(entrada.url ?? "/", "http://x").pathname);
    if (cortada || !(await pasa(ruta))) return void entrada.socket.destroy();
    const esPagina = entrada.headers["sec-fetch-mode"] === "navigate";
    const ida = pedir(
      { port: APP, path: entrada.url?.replaceAll(publicacion, PUBLICACION), method: entrada.method,
        headers: { ...entrada.headers, host: `localhost:${APP}`, ...(esPagina && { "accept-encoding": "identity" }) } },
      (vuelta) => {
        const partes: Buffer[] = [];
        vuelta.on("data", (parte: Buffer) => partes.push(parte));
        vuelta.on("end", () => {
          let cuerpo = Buffer.concat(partes);
          bajadas.push({ ruta, bytes: cuerpo.length, porDetras: entrada.headers.referer?.endsWith("/sw.js") ?? false });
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

/** Que numero le toco y en que archivos quedo algo que se pide con import(), segun la compilacion. */
function pieza(peticion: string): { id: number | string; files: string[] } {
  const lista = JSON.parse(readFileSync(".next/react-loadable-manifest.json", "utf8")) as Record<string, { id: number | string; files: string[] }>;
  const clave = Object.keys(lista).find((posible) => posible.endsWith(` -> ${peticion}`));
  expect(clave, `${peticion} se pide aparte`).toBeDefined();
  return lista[clave!]!;
}

test("Inicio no baja el codigo de las otras pestañas", async ({ page }) => {
  await abrir(page, "/");
  await expect(page.locator('a[href="/?feed=solicitudes"]:visible').first()).toBeVisible();
  const leer = (archivos: string[]) => archivos.map((archivo) => readFileSync(`.next/${archivo}`, "utf8"));
  const bajados = [...new Set(bajadas.map(({ ruta }) => ruta))].filter((ruta) => /^\/_next\/static\/.*\.js$/.test(ruta)).map((ruta) => ruta.replace("/_next/", ""));
  const inicio = bajados.filter((archivo) => leer([archivo])[0]!.includes('"data-navigation-kind":"home"'));
  expect(inicio, "el archivo de Inicio").toHaveLength(1);
  const kBde = (archivos: string[]) => Math.round(leer(archivos).join("").length / 1_000);
  const aparte = ["home/siguiendo-feed", "home/guest-home-feeds", "solicitudes/solicitudes-feed", "comunidades/comunidades-feed"].map((nombre) => {
    const { id, files } = pieza(`@/components/${nombre}`);
    // Con comillas detras no es la pieza: es la lista que dice en que archivo esta.
    const loTrae = (codigo: string) => new RegExp(`[{,]"?${id}"?:(?!")`).test(codigo);
    expect(leer(files).some(loTrae), `${nombre} va en un archivo suyo`).toBe(true);
    expect(leer(bajados).some(loTrae), `${nombre} baja sin haber tocado su pestaña`).toBe(false);
    return `${nombre} ${kBde(files)}`;
  });
  console.log(`[medida] Inicio, sin comprimir: ${bajados.length} archivos de codigo, ${kBde(bajados)} kB; el suyo, ${kBde(inicio)} kB. Aparte, en kB: ${aparte.join(", ")}.`);
});

test("si el codigo de una pestaña no llega, se dice y se reintenta sin recargar", async ({ page }) => {
  const suyos = pieza("@/components/home/guest-home-feeds").files.map((archivo) => `/_next/${archivo}`);
  let llega: (si: boolean) => void = () => {};
  const espera = new Promise<boolean>((listo) => { llega = listo; });
  await abrir(page, "/");
  pasa = (ruta) => (suyos.includes(ruta) ? espera : true);
  await page.evaluate(() => { document.documentElement.dataset.misma = "pagina"; });
  await page.locator('a[href="/?feed=solicitudes"]:visible').first().click();
  await expect(page.getByText("Cargando publicaciones")).toBeVisible();
  llega(false);
  const aviso = page.getByRole("alert").filter({ hasText: "No pudimos abrir esta pestaña" });
  await expect(aviso).toBeVisible();
  pasa = () => true;
  await aviso.getByRole("button", { name: "Reintentar" }).click();
  await expect(page.locator('[data-guest-preview="solicitudes"]')).toBeVisible();
  await expect(page.locator("html[data-misma]")).toBeAttached();
});
