/**
 * Las hojas de Administrar, la foto ampliada del muro y el filtro de categorias en un telefono, con la barra de abajo
 * puesta: los componentes y el CSS de verdad, y las acciones de servidor, el mapa y Next sustituidos. Sin servidor, sin
 * cuentas y sin .env.
 *
 * La barra (BottomNav) va despues del contenido en la pagina: una hoja en su misma capa le queda debajo, y la barra
 * tapa los botones que la hoja tenga hasta abajo. A 375 px, «Crear evento» no se podia tocar.
 */
import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

test.use({ viewport: { width: 375, height: 812 } });
// Abrir la pagina cuenta dentro de la primera prueba: con la maquina ocupada es lo mas lento.
test.describe.configure({ timeout: 60_000 });

const web = path.resolve(__dirname, "..");
const requireLocal = createRequire(path.join(web, "package.json"));

/** Los que van a un evento: una pagina llena y otra a medias. */
const POR_PAGINA = 50;
const VAN = 60;

const SUSTITUTOS: Record<string, string> = {
  "next/link": "export default function Link({ prefetch, scroll, ...props }) { return <a {...props} />; }",
  "next/image": "export default function Image() { return null; }",
  "next/navigation": `
    export const usePathname = () => "/comunidades/c1/administrar";
    export const useRouter = () => ({});
    export const useSearchParams = () => new URLSearchParams();`,
  "@/components/auth/auth-link": 'export { default } from "next/link";',
  "@/components/layout/chat-unread-provider": "export const useChatUnread = () => 0;",
  "./sell-link": 'export { default as SellLink } from "next/link";',
  "@/lib/haptics": "export const hapticLight = async () => {};",
  "@/lib/supabase/client": `
    const createSignedUrls = async (rutas) => ({
      data: rutas.map((path) => ({ path, signedUrl: "https://fotos.invalid/" + path, error: null })),
      error: null,
    });
    export const createClient = () => ({ storage: { from: () => ({ createSignedUrls }) } });`,
  "@/components/map/location-picker": "export default function LocationPicker() { return null; }",
  "@/components/shared/publication-options-sheet": "export const PublicationOptionsSheet = () => null;",
  "@sentry/nextjs": `
    export const getClient = () => undefined;
    export const captureException = () => {};
    export const captureMessage = () => {};`,
  "@/app/(marketplace)/comunidades/actions": `
    export const alternarLike = async () => ({ error: "No se usa en esta prueba" });
    export const eliminarPublicacion = alternarLike;
    export const editarCentro = () => new Promise(() => {});`,
  // Lo de adentro del mapa recibe el foco, pero desde la ventana no se ve.
  "@/components/map/apple-map-container": `
    export default function Mapa() {
      return <div style={{ height: 240 }} ref={(caja) => {
        if (!caja || caja.shadowRoot) return;
        caja.attachShadow({ mode: "open" }).innerHTML = '<div tabindex="0">Mapa</div>';
      }} />;
    }`,
  "@/app/(marketplace)/comunidades/acciones-muro": `
    export const fijarPublicacion = async () => ({ error: "No se usa en esta prueba" });
    export const establecerPublicacionGuardada = fijarPublicacion;`,
  "@/app/(marketplace)/comunidades/acciones-eventos": `
    export const crearEvento = async () => ({ error: "No se usa en esta prueba" });
    export const editarEvento = crearEvento;`,
  "@/app/(marketplace)/comunidades/acciones-fotos": "export const descartarFotos = async () => {};",
  // De estas hojas, solo la lista de asistentes se pide por su ruta.
  "@/lib/net/segundo-plano": `
    const vecinas = (a, b) =>
      Array.from({ length: b - a + 1 }, (_, i) => ({ user_id: "u" + (a + i), nombre: "Vecina " + (a + i), foto: null }));
    export const enSegundoPlano = () => async (_evento, cursor) => ({
      data: cursor
        ? { items: vecinas(${POR_PAGINA + 1}, ${VAN}), cursor: null }
        : { items: vecinas(1, ${POR_PAGINA}), cursor: { desde: "2026-12-20T10:00:00+00:00", user_id: "u${POR_PAGINA}" } },
    });`,
};

const ENTRADA = `
  import { createRoot } from "react-dom/client";
  import { AsistentesSheet } from "./components/comunidades/admin/asistentes-sheet";
  import { MoverCentroSheet } from "./components/comunidades/admin/mover-centro-sheet";
  import { EventoFormSheet } from "./components/comunidades/eventos/evento-form-sheet";
  import { ImagenesPublicacion } from "./components/comunidades/post-card";
  import { BottomNav } from "./components/layout/bottom-nav";
  import { FiltroCategoriasDrawer } from "./components/shared/filtro-categorias-drawer";

  const EVENTO = { id: "e1", titulo: "Limpieza del parque", asistentes_count: ${VAN}, cupo: null };
  const HOJAS = {
    evento: <EventoFormSheet communityId="00000000-0000-4000-8000-000000000001" evento={null} open onClose={() => {}} />,
    asistentes: <AsistentesSheet evento={EVENTO} open onClose={() => {}} />,
    foto: <ImagenesPublicacion rutas={["uno.jpg"]} autorNombre="Ana" />,
    filtro: <FiltroCategoriasDrawer seleccionadas={[]} onAplicar={() => {}} />,
    centro: <MoverCentroSheet communityId="c1" centro={{ lat: 19, lng: -98 }} open onClose={() => {}} onMovido={() => {}} />,
  };
  // La barra va despues del contenido, como en app/(marketplace)/layout.tsx.
  window.montar = (cual) =>
    createRoot(document.getElementById("root")).render(<><main>{HOJAS[cual]}</main><BottomNav isVendedor /></>);
`;

type Hoja = "evento" | "asistentes" | "foto" | "filtro" | "centro";
type Ventana = Window & { montar: (cual: Hoja) => void };

let script: string;
let css: string;

test.beforeAll(async () => {
  // Empaquetar y compilar el CSS en frio, con la maquina ocupada, tarda mas que cualquier prueba.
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
    plugins: [
      {
        name: "sustitutos",
        setup(build: {
          onResolve: (filtro: object, cb: (args: { path: string }) => object | undefined) => void;
          onLoad: (filtro: object, cb: (args: { path: string }) => object) => void;
        }) {
          build.onResolve({ filter: /.*/ }, ({ path: modulo }) =>
            Object.hasOwn(SUSTITUTOS, modulo) ? { path: modulo, namespace: "sustituto" } : undefined,
          );
          build.onLoad({ filter: /.*/, namespace: "sustituto" }, ({ path: modulo }) => ({
            contents: SUSTITUTOS[modulo],
            loader: "jsx",
            resolveDir: web,
          }));
        },
      },
    ],
  });
  script = outputFiles[0]!.text;

  const postcss = requireLocal(requireLocal.resolve("postcss", { paths: [requireLocal.resolve("@tailwindcss/postcss")] })) as (
    plugins: unknown[],
  ) => { process: (fuente: string, opciones: object) => Promise<{ css: string }> };
  const hoja = path.join(web, "app/globals.css");
  const fuente = readFileSync(hoja, "utf8").replace(
    '@import "tailwindcss";',
    `@import "tailwindcss" source(none);
@source "../components/product/bottom-sheet.tsx";
@source "../components/layout/bottom-nav.tsx";
@source "../components/comunidades/admin/asistentes-sheet.tsx";
@source "../components/comunidades/admin/mover-centro-sheet.tsx";
@source "../components/comunidades/admin/centro-map.tsx";
@source "../components/comunidades/eventos";
@source "../components/comunidades/post-card.tsx";
@source "../components/shared/filtro-categorias-drawer.tsx";
@source "../components/ui";`,
  );
  const tailwind = requireLocal("@tailwindcss/postcss") as () => unknown;
  css =
    readFileSync(requireLocal.resolve("glisse/styles.css"), "utf8") +
    (await postcss([tailwind()]).process(fuente, { from: hoja })).css;
});

async function abrir(page: Page, cual: Hoja): Promise<void> {
  await page.route("**/*", (ruta) => ruta.abort());
  await page.setContent(
    '<!DOCTYPE html><html lang="es"><head><meta name="viewport" content="width=device-width, initial-scale=1"/></head><body><div id="root"></div></body></html>',
  );
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ content: script });
  await page.evaluate((hoja) => (window as unknown as Ventana).montar(hoja), cual);
  // Sin la barra a la vista, las dos pruebas pasarian sin comprobar nada.
  await expect(page.getByRole("link", { name: "Inicio" })).toBeInViewport();
}

/** Las pestanas de la barra que se tocarian con la hoja abierta: lo que hay en el centro de cada una. */
const pestanasQueAsoman = (page: Page): Promise<string[]> =>
  page.locator('nav[aria-label="Navegación principal"] a').evaluateAll((pestanas) =>
    pestanas
      .filter((pestana) => {
        const { left, top, width, height } = pestana.getBoundingClientRect();
        return pestana.contains(document.elementFromPoint(left + width / 2, top + height / 2));
      })
      .map((pestana) => pestana.id),
  );

test("Crear evento: el boton de abajo se toca aunque este la barra", async ({ page }) => {
  await abrir(page, "evento");
  const hoja = page.getByRole("dialog", { name: "Crear evento" });

  await hoja.getByRole("button", { name: "Crear evento", exact: true }).click({ timeout: 5_000 });

  await expect(hoja.getByRole("alert")).toBeVisible();
  expect(await pestanasQueAsoman(page)).toEqual([]);
});

test("Crear evento: el aviso sigue a lo que falta y se quita al corregirlo", async ({ page }) => {
  await abrir(page, "evento");
  const hoja = page.getByRole("dialog", { name: "Crear evento" });
  const aviso = hoja.getByRole("alert");
  await hoja.getByRole("button", { name: "Crear evento", exact: true }).click();
  await expect(aviso).toHaveText("Elige la fecha y la hora de inicio.");

  // Escribir en otro campo no lo quita: la fecha sigue faltando.
  await hoja.getByLabel("Título").fill("Limpieza del parque");
  await expect(aviso).toHaveText("Elige la fecha y la hora de inicio.");

  await hoja.getByLabel("Fecha de inicio").fill("2099-12-24");
  await hoja.getByLabel("Hora de inicio").fill("10:00");
  await expect(aviso).toContainText("El lugar debe tener");

  await hoja.getByLabel("Nombre del lugar").fill("Parque Juárez");
  await expect(aviso).toHaveCount(0);
});

test("La foto ampliada del muro cubre tambien la barra", async ({ page }) => {
  await abrir(page, "foto");
  const foto = page.getByRole("button", { name: "Ver Imagen 1 de 1 publicada por Ana" });
  await expect(foto).toBeEnabled();
  expect(await pestanasQueAsoman(page)).not.toEqual([]);

  await foto.click();

  await expect(page.getByRole("dialog", { name: "Imagen ampliada" })).toBeVisible();
  expect(await pestanasQueAsoman(page)).toEqual([]);
});

test("Asistentes: «Cargar más» se toca aunque este la barra", async ({ page }) => {
  await abrir(page, "asistentes");
  const hoja = page.getByRole("dialog", { name: "Asistentes" });
  await expect(hoja.getByRole("listitem")).toHaveCount(POR_PAGINA);

  await hoja.getByRole("button", { name: "Cargar más" }).click({ timeout: 5_000 });

  await expect(hoja.getByRole("listitem")).toHaveCount(VAN);
  expect(await pestanasQueAsoman(page)).toEqual([]);
});

test("Filtro de categorías: con teclado, el foco se queda dentro, sin anillo, y al cerrar regresa", async ({ page }) => {
  await abrir(page, "filtro");
  const boton = page.getByTestId("filtro-categorias-trigger");
  await boton.focus();
  await page.keyboard.press("Enter");

  const hoja = page.getByRole("dialog", { name: "Categorías" });
  await expect(hoja).toBeFocused();
  expect(await hoja.evaluate((el) => [getComputedStyle(el).outlineStyle, getComputedStyle(el).borderRadius])).toEqual(["none", "0px"]);

  // Hacia atrás desde la hoja va a su último botón; de ahí, hacia adelante, al primero.
  await page.keyboard.press("Shift+Tab");
  await expect(hoja.getByRole("button", { name: "Aplicar" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(hoja.getByRole("button", { name: "Cerrar" })).toBeFocused();

  await page.keyboard.press("Escape");
  await expect(hoja).toHaveCount(0);
  await expect(boton).toBeFocused();
});

test("Mover el centro: con teclado se llega al mapa y a cada botón encendido, también mientras guarda", async ({ page }) => {
  await abrir(page, "centro");
  const hoja = page.getByRole("dialog", { name: "Mover el centro de la comunidad" });
  await expect(hoja.getByText("Arrastra el pin o toca el mapa para mover el centro")).toBeVisible();
  await expect(hoja).toBeFocused();

  /** Por dónde pasa el foco en `veces` teclazos. */
  const recorrer = async (tecla: "Tab" | "Shift+Tab", veces: number) => {
    const paradas: string[] = [];
    for (let i = 0; i < veces; i++) {
      await page.keyboard.press(tecla);
      // La vuelta que no da la ventana la corrige en el siguiente turno.
      await page.waitForTimeout(50);
      paradas.push(await hoja.evaluate((ventana) => {
        const activo = document.activeElement;
        if (activo === ventana) return "la ventana";
        if (!ventana.contains(activo)) return "fuera";
        return activo!.closest("button") ? activo!.getAttribute("aria-label") ?? activo!.textContent! : "el mapa";
      }));
    }
    return paradas;
  };
  const TODAS = ["Cerrar", "Guardar nuevo centro", "Usar mi ubicación actual", "el mapa"];
  for (const tecla of ["Tab", "Shift+Tab"] as const) {
    expect([...new Set(await recorrer(tecla, 6))].sort(), tecla).toEqual(TODAS);
  }
  const mapa = hoja.getByRole("group", { name: "Mapa para mover el centro" });
  await mapa.focus();
  // Las esquinas del mapa, no las de la regla general del foco.
  expect(await mapa.evaluate((el) => [el.matches(":focus-visible"), getComputedStyle(el).borderRadius])).toEqual([true, "16px"]);

  // Al guardar se apagan todos los botones: queda el mapa.
  await hoja.getByRole("button", { name: "Guardar nuevo centro" }).click();
  await expect(hoja.getByRole("button", { name: "Guardar nuevo centro" })).toBeDisabled();
  for (const tecla of ["Tab", "Shift+Tab"] as const) {
    const paradas = await recorrer(tecla, 4);
    expect(paradas, tecla).toContain("el mapa");
    expect(paradas, tecla).not.toContain("fuera");
  }
});
