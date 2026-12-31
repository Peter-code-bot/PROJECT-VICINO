/**
 * El aviso flotante no tapa la barra de abajo ni el botón «+»: mientras se ve, se pueden tocar. Con la barra, los avisos y la
 * hoja de estilos de verdad, sin servidor, sin cuentas y sin red, como app-movil-isolated.spec.ts.
 */
import { expect, test, type Page } from "@playwright/test";
import { abrirPaginaAislada, prepararPaginaAislada, type PaginaAislada } from "./helpers/pagina-aislada";

const SUSTITUTOS: Record<string, string> = {
  "@/components/auth/auth-link": 'export { default } from "next/link";',
  "@/components/layout/chat-unread-provider": "export const useChatUnread = () => 0;",
  "./sell-link": 'export { default as SellLink } from "next/link";',
};

const ENTRADA = `
  import { useState } from "react";
  import { createRoot } from "react-dom/client";
  import { Toaster, toast } from "sonner";
  import { BottomNav } from "./components/layout/bottom-nav";

  function App() {
    const [encima, setEncima] = useState("");
    window.poner = setEncima;
    return (
      <>
        <main>Inicio</main>
        {encima === "ventana" && <div data-modal-open="true" />}
        {encima === "caja" && <div data-sobre-la-barra />}
        {encima === "boton" && <button className="lg-button boton-flotante-vidrio" aria-label="Crear solicitud">+</button>}
        <BottomNav isVendedor />
        <Toaster richColors position="bottom-center" />
      </>
    );
  }
  window.avisar = () => toast.success("Oferta enviada", { duration: Infinity });
  createRoot(document.getElementById("root")).render(<App />);`;

/** Lo que deja sonner debajo del aviso: en pantallas de hasta 600 px, y en las demás. */
const ABAJO_EN_TELEFONO = 16;
const ABAJO_EN_GRANDE = 24;

let pagina: PaginaAislada;
test.beforeAll(async () => { pagina = await prepararPaginaAislada(ENTRADA, SUSTITUTOS); });

async function abrirConAviso(page: Page, ancho: number, alto: number, encima = ""): Promise<void> {
  await page.setViewportSize({ width: ancho, height: alto });
  await abrirPaginaAislada(page, pagina);
  await expect(page.locator("main")).toBeVisible();
  await page.evaluate((que) => {
    const ventana = window as unknown as { poner: (que: string) => void; avisar: () => void };
    ventana.poner(que);
    ventana.avisar();
  }, encima);
  await expect(page.getByText("Oferta enviada")).toBeVisible();
}

/** Lo que falta del aviso al borde de abajo, ya quieto. */
const abajoDelAviso = (page: Page) => page.locator("[data-sonner-toast]").evaluate((aviso) => Math.round(innerHeight - aviso.getBoundingClientRect().bottom));

/** Los controles que reciben su propio toque en el centro, y los que no porque algo los tapa. */
const controles = (page: Page) => page.evaluate(() => {
  const todos = [...document.querySelectorAll<HTMLElement>(".shell-barra-inferior a[id^=nav-], .boton-flotante-vidrio")];
  const tapado = (control: HTMLElement) => {
    const { left, top, width, height } = control.getBoundingClientRect();
    const encima = document.elementFromPoint(left + width / 2, top + height / 2);
    return !encima || !control.contains(encima);
  };
  return { cuantos: todos.length, tapados: todos.filter(tapado).map((control) => control.getAttribute("aria-label")) };
});

for (const [ancho, alto] of [[320, 568], [360, 740], [412, 915]] as const) {
  for (const [encima, cuantos] of [["", 5], ["boton", 6]] as const) {
    test(`a ${ancho} px, con un aviso a la vista se puede tocar cada pestaña${encima && " y el botón «+»"}`, async ({ page }) => {
      await abrirConAviso(page, ancho, alto, encima);
      await expect(async () => {
        expect(await controles(page)).toEqual({ cuantos, tapados: [] });
        const ultimo = (await page.locator(encima ? ".boton-flotante-vidrio" : ".barra-vidrio").boundingBox())!;
        const aviso = (await page.locator("[data-sonner-toast]").boundingBox())!;
        expect(aviso.y + aviso.height).toBeLessThanOrEqual(ultimo.y);
      }).toPass({ timeout: 5_000 });
    });
  }
}

for (const encima of ["ventana", "caja"]) {
  test(`con una ${encima} encima de la barra, el aviso se queda abajo y no la tapa`, async ({ page }) => {
    await abrirConAviso(page, 360, 740, encima);
    await expect.poll(() => abajoDelAviso(page)).toBe(ABAJO_EN_TELEFONO);
  });
}

test("en una computadora no hay barra de abajo, y el aviso sale donde siempre", async ({ page }) => {
  await abrirConAviso(page, 1280, 800);
  await expect(page.locator(".shell-barra-inferior")).toBeHidden();
  await expect.poll(() => abajoDelAviso(page)).toBe(ABAJO_EN_GRANDE);
});
