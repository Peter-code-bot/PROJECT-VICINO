/**
 * Lo que se desliza de lado en Inicio, en un teléfono: se nota que la fila sigue, al regresar de una publicación la
 * fila está donde se dejó, y la pestaña abierta se lee entera. Sin servidor, sin cuentas y sin red, como
 * app-movil-isolated.spec.ts.
 */
import { expect, test, type Locator, type Page } from "@playwright/test";
import { abrirPaginaAislada, prepararPaginaAislada, type PaginaAislada } from "./helpers/pagina-aislada";

/** El margen de la pantalla: ahí empieza la primera tarjeta. */
const MARGEN = 16;
/** Lo que ocupa el difuminado de las pestañas (home-tabs-fila.tsx). */
const DIFUMINADO = 40;

const SUSTITUTOS: Record<string, string> = {
  "@/app/(marketplace)/favoritos/actions": "export const toggleFavorite = async () => ({});",
  "@/components/auth/muro-sesion": "export const useMuroSesion = () => ({ haySesion: true, pedirSesion: () => true });",
  "@/lib/supabase/client": `
    export const createClient = () => ({ auth: {
      getSession: async () => ({ data: { session: null } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    } });`,
};

/**
 * «Recientes» y «Hogar» traen lo mismo a propósito: con pocas publicaciones pasa, y cada una guarda su lugar. En cada
 * visita hay publicaciones nuevas al principio, como cuando alguien publica mientras se mira otra pantalla.
 */
const ENTRADA = `
  import { useState } from "react";
  import { createRoot } from "react-dom/client";
  import { HomeTabs } from "./components/home/home-tabs";
  import { ProductCarousel } from "./components/home/product-carousel";
  import { SessionDataProvider } from "./components/layout/session-data-provider";

  const productos = (cuantos) => Array.from({ length: cuantos }, (_, i) => cuantos - i).map((i) => ({
    id: "p" + i, titulo: "Maceta de barro " + i, precio: 1250, modo_precio: "precio", precio_negociable: true, imagen_principal: null,
    categoria: "hogar", slug: "maceta-" + i, product_categories: [],
    profiles: { nombre: "Florería de la esquina", trust_level: "nuevo", average_rating: 0, reviews_count: 0 },
  }));

  function App() {
    const [visita, setVisita] = useState(0);
    const enInicio = visita % 2 === 0;
    return (
      <SessionDataProvider userId="" revision="">
        <button onClick={() => setVisita(visita + 1)}>{enInicio ? "Salir" : "Regresar"}</button>
        {enInicio && <>
          <HomeTabs active={window.pestana ?? "parati"} />
          <main className="space-y-6 px-4">
            {["recientes", "hogar"].map((fila) => <section key={fila} aria-label={fila}><ProductCarousel fila={fila} products={productos(12 + visita)} /></section>)}
          </main>
        </>}
      </SessionDataProvider>
    );
  }
  createRoot(document.getElementById("root")).render(<App />);`;

let pagina: PaginaAislada;
test.beforeAll(async () => { pagina = await prepararPaginaAislada(ENTRADA, SUSTITUTOS); });

const fila = (page: Page, nombre: string) => page.getByRole("region", { name: nombre });
const tarjetas = (deLaFila: Locator) => deLaFila.locator("a[id^=product-]");

/** La tarjeta que quedó al principio de la fila, ya quieta. */
async function alPrincipio(deLaFila: Locator): Promise<number> {
  const izquierdas = () => tarjetas(deLaFila).evaluateAll((todas) => todas.map((una) => una.getBoundingClientRect().left));
  await expect(async () => {
    const antes = await izquierdas();
    await deLaFila.page().waitForTimeout(120);
    expect(await izquierdas()).toEqual(antes);
  }).toPass();
  const distancias = (await izquierdas()).map((izquierda) => Math.abs(izquierda - MARGEN));
  return distancias.indexOf(Math.min(...distancias));
}

/** Arrastra y suelta con el dedo quieto: con impulso, hasta dónde llega dependería de lo rápida que sea la máquina. */
async function deslizar(page: Page, deLaFila: Locator, cuanto: number): Promise<void> {
  const caja = (await deLaFila.boundingBox())!;
  const [x, y] = [caja.x + caja.width - 40, caja.y + 60];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - cuanto, y, { steps: 12 });
  await page.waitForTimeout(250);
  await page.mouse.up();
}

for (const ancho of [320, 360, 375, 390, 412]) {
  test(`a ${ancho} px se nota que la fila sigue: la última tarjeta a la vista se ve a medias`, async ({ page }) => {
    await page.setViewportSize({ width: ancho, height: 740 });
    const pedidos = await abrirPaginaAislada(page, pagina);
    const cajas = await tarjetas(fila(page, "recientes")).evaluateAll((todas) => todas.map((una) => {
      const { left, right } = una.getBoundingClientRect();
      return { left, right, cortado: una.scrollWidth > una.clientWidth };
    }));
    expect(cajas[0]!.left).toBe(MARGEN);
    const ultima = cajas.filter(({ left }) => left < ancho).at(-1)!;
    expect(ancho - ultima.left, "lo que se asoma").toBeGreaterThanOrEqual(15);
    expect(ultima.right - ancho, "lo que falta por ver").toBeGreaterThanOrEqual(15);
    expect(cajas.some(({ cortado }) => cortado)).toBe(false);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), "nada se sale de lado").toBe(0);
    expect(pedidos).toEqual([]);
  });
}

test("al salir de una fila y regresar, está donde se dejó aunque haya algo nuevo, y la otra no se movió", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const pedidos = await abrirPaginaAislada(page, pagina);
  expect(await alPrincipio(fila(page, "recientes"))).toBe(0);
  await deslizar(page, fila(page, "recientes"), 260);
  const dejada = await alPrincipio(fila(page, "recientes"));
  expect(dejada).toBeGreaterThan(0);

  await page.getByRole("button", { name: "Salir" }).click();
  await expect(fila(page, "recientes")).toHaveCount(0);
  await page.getByRole("button", { name: "Regresar" }).click();

  expect(await alPrincipio(fila(page, "recientes"))).toBe(dejada);
  expect(await alPrincipio(fila(page, "hogar"))).toBe(0);
  expect(pedidos).toEqual([]);
});

for (const ancho of [320, 360, 412]) {
  for (const pestana of ["solicitudes", "comunidades"]) {
    test(`a ${ancho} px, la pestaña «${pestana}» abierta se lee entera, fuera del difuminado`, async ({ page }) => {
      await page.setViewportSize({ width: ancho, height: 740 });
      await page.addInitScript((abierta) => { Object.assign(window, { pestana: abierta }); }, pestana);
      await abrirPaginaAislada(page, pagina);
      const activa = page.locator('a[aria-current="page"]');
      await expect(activa).toHaveText(new RegExp(pestana, "i"));
      await expect(async () => {
        const { left, right, difuminada } = await activa.evaluate((tab) => {
          const { left, right } = tab.getBoundingClientRect();
          const carril = tab.parentElement!.parentElement!;
          return { left, right, difuminada: getComputedStyle(carril).maskImage !== "none" };
        });
        expect(left).toBeGreaterThanOrEqual(0);
        // Un píxel de más: el ancho de las letras trae fracciones.
        expect(right).toBeLessThanOrEqual(ancho - (difuminada ? DIFUMINADO : 0) + 1);
      }).toPass({ timeout: 5_000 });
    });
  }
}
