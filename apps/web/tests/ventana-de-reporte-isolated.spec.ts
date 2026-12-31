/**
 * Reportar a una persona o una solicitud se hace en una ventana que cubre la pantalla, esté donde esté el botón; y el
 * encabezado de la tienda se lee completo en un teléfono angosto. Con las piezas y la hoja de estilos de verdad, sin
 * servidor, sin cuentas y sin red, como app-movil-isolated.spec.ts.
 */
import { expect, test, type Page } from "@playwright/test";
import { abrirPaginaAislada, prepararPaginaAislada, type PaginaAislada } from "./helpers/pagina-aislada";

const SUSTITUTOS: Record<string, string> = {
  "@/lib/moderation/use-block-user": "export const useBlockUser = () => async () => true;",
  "@/components/cuentas/confirmacion-cuenta": "export const ConfirmacionCuenta = () => null;",
  "@/components/shared/follow-button": "export const FollowButton = () => null;",
  "@/components/profile/avatar-with-upload": 'export const AvatarWithUpload = () => <div style={{ width: 80, height: 80 }} />;',
  "@/components/profile/trust-progress-badge": 'export const TrustProgressBadge = () => <div style={{ width: 42, height: 42 }} />;',
  "@/components/profile/payment-methods-badge": 'export const PaymentMethodsBadge = () => <div style={{ width: 42, height: 42 }} />;',
};

const ENTRADA = `
  import { createRoot } from "react-dom/client";
  import { ReportMenuButton } from "./components/moderation/report-menu-button";
  import { ProfileHeader } from "./app/(marketplace)/perfil/profile-header";

  const cuenta = { id: "v1", nombre: "Barro y Maíz", username: "barro", es_vendedor: true, seller_type: "casual", trust_level: "nuevo" };
  // Una tienda con muchas publicaciones, y la barra de una solicitud: lo que llevan encima sus botones de verdad.
  const Tienda = () => (
    <main className="animate-fade-in-up" style={{ minHeight: 4000 }}>
      <ReportMenuButton targetType="user" targetId="u1" targetLabel="Ana" />
    </main>
  );
  const Solicitud = () => (
    <main style={{ minHeight: 2000 }}>
      <div className="sticky top-(--cabecera-alto) z-30 bg-background/80 backdrop-blur-lg border-b border-border/50">
        <ReportMenuButton targetType="purchase_request" targetId="s1" targetLabel="Busco lavadora" />
      </div>
    </main>
  );
  const Encabezado = ({ calificacion }) => (
    <main className="px-4">
      <ProfileHeader isPublic profile={{ ...cuenta, average_rating: calificacion, reviews_count: 2 }} productCount={15} followersCount={128} followingCount={34} />
    </main>
  );
  const PANTALLAS = {
    tienda: <Tienda />, solicitud: <Solicitud />,
    "encabezado con reseñas": <Encabezado calificacion={4.5} />, "encabezado sin reseñas": <Encabezado calificacion={0} />,
  };
  const raiz = createRoot(document.getElementById("root"));
  window.poner = (cual) => raiz.render(PANTALLAS[cual]);`;

let pagina: PaginaAislada;
test.beforeAll(async () => {
  test.setTimeout(120_000);
  pagina = await prepararPaginaAislada(ENTRADA, SUSTITUTOS);
});

async function abrir(page: Page, cual: string, ancho: number, alto = 740): Promise<void> {
  await page.setViewportSize({ width: ancho, height: alto });
  await abrirPaginaAislada(page, pagina);
  await page.evaluate((nombre) => (window as unknown as { poner: (nombre: string) => void }).poner(nombre), cual);
  await expect(page.locator("main")).toBeVisible();
  // La entrada de la tienda dura 0.6 s; lo que estorbaba es lo que deja puesto al terminar.
  await page.locator("main").evaluate(async (main) => { await Promise.all(main.getAnimations().map((animacion) => animacion.finished)); });
}

/** Lo que mide una capa fija puesta en body. El ancho de la página no sirve: según el sistema, la barra de desplazamiento le quita 10 px. */
const laPantalla = (page: Page) => page.evaluate(() => {
  const capa = document.createElement("div");
  capa.style.cssText = "position:fixed;inset:0";
  document.body.append(capa);
  const { x, y, width, height } = capa.getBoundingClientRect();
  capa.remove();
  return { x, y, width, height };
});

for (const [donde, titulo] of [["tienda", "Reportar usuario"], ["solicitud", "Reportar solicitud"]] as const) {
  for (const [ancho, alto] of [[320, 568], [375, 812], [1280, 800]] as const) {
    test(`desde una ${donde}, a ${ancho} px, la ventana cubre la pantalla y se alcanza de su título a su botón`, async ({ page }) => {
      await abrir(page, donde, ancho, alto);
      await page.getByRole("button", { name: "Más opciones" }).click();
      await page.getByRole("menuitem", { name: titulo }).click();
      const ventana = page.getByRole("dialog", { name: titulo });
      await expect(ventana).toBeVisible();
      expect(await ventana.boundingBox()).toEqual(await laPantalla(page));
      for (const pieza of [ventana.getByRole("heading", { name: titulo }), ventana.getByRole("button", { name: "Cancelar" }), ventana.getByRole("button", { name: "Enviar reporte" })]) {
        await expect(pieza).toBeInViewport({ ratio: 1 });
      }
      await ventana.getByRole("button", { name: "Cancelar" }).click();
      await expect(ventana).toHaveCount(0);
    });
  }
}

/** Los letreros del encabezado, por renglón, y el menor hueco entre dos vecinos. */
const letreros = (page: Page) => page.evaluate(() => {
  const todos = [...document.querySelectorAll<HTMLElement>("main p.uppercase")].map((letrero) => ({ texto: letrero.textContent?.trim(), caja: letrero.getBoundingClientRect() }));
  const huecos = todos.slice(1).flatMap(({ caja }, i) => (Math.abs(caja.top - todos[i]!.caja.top) < 2 ? [caja.left - todos[i]!.caja.right] : []));
  return { textos: todos.map(({ texto }) => texto), renglones: todos.length - huecos.length, hueco: Math.min(...huecos), derecha: Math.max(...todos.map(({ caja }) => caja.right)) };
});

// Con la letra de la app caben en un renglón desde 360 px; con otra más ancha, el último baja en vez de pegarse.
for (const ancho of [320, 360, 375, 412]) {
  test(`a ${ancho} px, los cuatro datos de una tienda con reseñas no se pegan ni se salen`, async ({ page }) => {
    await abrir(page, "encabezado con reseñas", ancho);
    const vistos = await letreros(page);
    expect(vistos.textos).toEqual(["Productos", "Seguidores", "Siguiendo", "Reseñas"]);
    expect(vistos.renglones).toBeLessThanOrEqual(2);
    expect(vistos.hueco).toBeGreaterThanOrEqual(4);
    expect(vistos.derecha).toBeLessThanOrEqual(ancho - 16);
  });
}

test("sin reseñas son tres datos, en un renglón", async ({ page }) => {
  await abrir(page, "encabezado sin reseñas", 360);
  const vistos = await letreros(page);
  expect([vistos.textos, vistos.renglones]).toEqual([["Productos", "Seguidores", "Siguiendo"], 1]);
});
