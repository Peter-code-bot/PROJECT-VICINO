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
 *
 * Inicio y Entrar tienen un tope de peso: esta, y como se sube, en lib/pruebas/tope-de-peso.ts.
 */
import { readFileSync } from "node:fs";
import { createServer, request as pedir, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type Page } from "@playwright/test";
import { revisarPeso } from "../lib/pruebas/tope-de-peso";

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
  revisarPeso("Entrar", kB(deLaPagina));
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

/** En cuales de esos archivos esta su codigo. Con comillas detras no es la pieza: es la lista que dice donde esta. */
function conSuCodigo(peticion: string, archivos: string[]): string[] {
  const dentro = new RegExp(`[{,]"?${pieza(peticion).id}"?:(?!")`);
  return archivos.filter((archivo) => dentro.test(readFileSync(`.next/${archivo}`, "utf8")));
}

const SIN_CUENTA = "@/components/home/guest-home-feeds";
/** Detiene el codigo de las pestañas de quien entra sin cuenta hasta que se diga si llega. */
function detener(): (llega: boolean) => void {
  const suyos = conSuCodigo(SIN_CUENTA, pieza(SIN_CUENTA).files).map((archivo) => `/_next/${archivo}`);
  let decir: (llega: boolean) => void = () => {};
  const espera = new Promise<boolean>((listo) => { decir = listo; });
  pasa = (ruta) => (suyos.includes(ruta) ? espera : true);
  return decir;
}

test("Inicio no baja el codigo de las otras pestañas", async ({ page }) => {
  await abrir(page, "/");
  await expect(page.locator('a[href="/?feed=solicitudes"]:visible').first()).toBeVisible();
  const leer = (archivo: string) => readFileSync(`.next/${archivo}`, "utf8");
  const bajados = [...new Set(bajadas.map(({ ruta }) => ruta))].filter((ruta) => /^\/_next\/static\/.*\.js$/.test(ruta)).map((ruta) => ruta.replace("/_next/", ""));
  const inicio = bajados.filter((archivo) => leer(archivo).includes('"data-navigation-kind":"home"'));
  expect(inicio, "el archivo de Inicio").toHaveLength(1);
  const kBde = (archivos: string[]) => Math.round(archivos.map(leer).join("").length / 1_000);
  const aparte = [SIN_CUENTA, "@/components/home/siguiendo-feed", "@/components/solicitudes/solicitudes-feed", "@/components/comunidades/comunidades-feed"].map((peticion) => {
    const { files } = pieza(peticion);
    expect(conSuCodigo(peticion, files), `${peticion} va en un archivo suyo`).not.toEqual([]);
    expect(conSuCodigo(peticion, bajados), `${peticion} baja sin haber tocado su pestaña`).toEqual([]);
    return `${peticion.split("/").at(-1)} ${kBde(files)}`;
  });
  console.log(`[medida] Inicio, sin comprimir: ${bajados.length} archivos de codigo, ${kBde(bajados)} kB; el suyo, ${kBde(inicio)} kB. Aparte, en kB: ${aparte.join(", ")}.`);
  revisarPeso("Inicio", kBde(bajados));
});

test("si el codigo de una pestaña no llega, se dice y se reintenta sin recargar", async ({ page }) => {
  await abrir(page, "/");
  const llega = detener();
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

test("al abrir directo una pestaña, lo que ya se ve se queda mientras baja su codigo", async ({ page }) => {
  const llega = detener();
  // El telefono en oscuro y la app en claro: al arrancar cambia el tema, y ahi se iba por el esqueleto.
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto(`${sitio}/?feed=solicitudes`, { waitUntil: "commit" });
  await expect(page.locator('[data-guest-preview="solicitudes"]')).toBeVisible();
  // Que se vea, no solo que exista: React esconde lo anterior sin quitarlo. Y desde ya, por si se fue antes de llegar aqui.
  await page.evaluate(() => {
    const mirar = () => {
      const seVe = [...document.querySelectorAll("[data-guest-preview]")].some((una) => una.getClientRects().length > 0);
      if (!seVe) document.documentElement.dataset.seFue = "si";
    };
    mirar();
    new MutationObserver(mirar).observe(document.body, { attributes: true, attributeFilter: ["style"], childList: true, subtree: true });
  });
  await page.waitForFunction(() => "__vicinoNavigationMetrics" in window);
  await page.waitForTimeout(1_000);
  await expect(page.locator("html[data-se-fue]")).toHaveCount(0);
  llega(true);
  // Con hora ya no es la del servidor, que lleva un cero.
  await expect(page.locator('[data-navigation-kind="home"]')).toHaveAttribute("data-navigation-ready", /:[1-9]\d*$/);
  await expect(page.locator("html[data-se-fue]")).toHaveCount(0);
});
