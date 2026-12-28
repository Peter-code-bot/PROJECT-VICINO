/**
 * Publicar con fotos en un navegador de verdad: el formulario de «Vender» entero, con su recortador y con las fotos
 * preparadas y recortadas por el navegador.
 *
 * Lo que toca un servidor está sustituido: el almacén guarda en la página lo que le suben y falla cuando la prueba se
 * lo pide, y la acción de publicar apunta lo que recibió y contesta con la redirección que manda Next. El mapa no se
 * abre: la ubicación se pone con «Usar la ubicación de tu última publicación». No hay servidor, cuentas ni red.
 */
import { expect, test, type Page } from "@playwright/test";
import sharp from "sharp";
import { abrirPaginaAislada, prepararPaginaAislada, type PaginaAislada } from "./helpers/pagina-aislada";

type Ensayo = Window & {
  ensayo: {
    /** Cada foto que se intentó subir, en orden. */
    subidas: Array<{ ruta: string; tipo: string; bytes: number; quedo: boolean }>;
    /** Lo que hay en el almacén, por ruta. */
    almacen: Record<string, Blob>;
    /** Los intentos de subida que fallan, contados desde 1. */
    fallan: number[];
    /** Con las subidas detenidas, cada una espera a que la prueba la suelte. */
    detenerSubidas: boolean;
    detenidas: Array<() => void>;
    /** Lo que recibió la acción de publicar en cada llamada. */
    envios: Array<Record<string, string>>;
    /** Si la próxima respuesta de la acción se pierde en el camino. */
    seCortaAlPublicar: boolean;
    /** La ficha que se abrió. */
    abrio: string[];
    reportes: string[];
  };
};

const SUSTITUTOS: Record<string, string> = {
  "@/components/map/delivery-map": "export default function DeliveryMap() { return null; }",
  // Los videos tienen su propia prueba (apps/web/scripts/test-browser-video.mjs): aquí solo se publican fotos.
  "@/lib/media/prepare-product-video": `
    export const prepareProductVideo = async () => { throw new Error("En esta prueba no hay videos"); };`,
  "@/lib/haptics": "export const hapticMedium = async () => {};",
  "@/lib/observability/reportar": `
    export const reportarError = (error) => { window.ensayo.reportes.push(String(error?.message ?? error)); };
    export const reportarMensaje = (mensaje) => { window.ensayo.reportes.push(String(mensaje)); };`,
  "@/lib/supabase/client": `
    const almacen = {
      async upload(ruta, archivo) {
        const { ensayo } = window;
        const intento = ensayo.subidas.push({ ruta, tipo: archivo.type, bytes: archivo.size, quedo: false });
        if (ensayo.detenerSubidas) await new Promise((soltar) => { ensayo.detenidas.push(soltar); });
        if (ensayo.fallan.includes(intento)) return { data: null, error: { statusCode: "500", message: "Internal Server Error" } };
        // El almacén no deja escribir encima.
        if (ensayo.almacen[ruta]) return { data: null, error: { statusCode: "409", message: "The resource already exists" } };
        ensayo.almacen[ruta] = archivo;
        ensayo.subidas[intento - 1].quedo = true;
        return { data: { path: ruta }, error: null };
      },
      async remove(rutas) {
        for (const ruta of rutas) delete window.ensayo.almacen[ruta];
        return { data: [], error: null };
      },
      getPublicUrl: (ruta) => ({ data: { publicUrl: "https://fotos.invalid/" + ruta } }),
    };
    export const createClient = () => ({
      auth: { getUser: async () => ({ data: { user: { id: "vendedora" } }, error: null }) },
      storage: { from: () => almacen },
    });`,
  "./actions": `
    export async function createProduct(datos) {
      const { ensayo } = window;
      ensayo.envios.push(Object.fromEntries([...datos].map(([campo, valor]) => [campo, String(valor)])));
      await new Promise((listo) => setTimeout(listo, 20));
      if (ensayo.seCortaAlPublicar) {
        ensayo.seCortaAlPublicar = false;
        throw new TypeError("Failed to fetch");
      }
      throw Object.assign(new Error("NEXT_REDIRECT"), {
        digest: "NEXT_REDIRECT;replace;/hogar/maceta-de-barro?from=publication&nueva=1;303;",
      });
    }
    export const updateProductFull = async () => ({ error: "En esta prueba no se edita" });`,
};

const ENTRADA = `
  import { createRoot } from "react-dom/client";
  import { ProductForm } from "./app/(marketplace)/vender/product-form";
  import { Toaster } from "sonner";

  const ensayo = window.ensayo = {
    subidas: [], almacen: {}, fallan: [], detenerSubidas: false, detenidas: [], envios: [], seCortaAlPublicar: false, abrio: [], reportes: [],
  };
  // La redirección de una acción llega como un error sin atrapar, y el enrutador de Next la atiende así.
  window.addEventListener("error", (evento) => {
    const digest = String(evento.error?.digest ?? "");
    if (!digest.startsWith("NEXT_REDIRECT;")) return;
    evento.preventDefault();
    ensayo.abrio.push(digest.split(";")[2]);
  });
  createRoot(document.getElementById("root")).render(
    <main className="mx-auto max-w-2xl p-4">
      <ProductForm userId="vendedora" ubicacionAnterior={{ lat: 19.04, lng: -98.2, etiqueta: "Centro, Puebla" }} />
      <Toaster richColors position="bottom-center" />
    </main>,
  );
`;

test.describe.configure({ timeout: 60_000 });

let pagina: PaginaAislada;
/** Dos fotos hechas aquí, de color distinto: en el repo no hay ninguna imagen de prueba. */
let fotos: Array<{ name: string; mimeType: string; buffer: Buffer }>;
let pedidos: string[] = [];
let fallosDePagina: string[] = [];

test.beforeAll(async () => {
  // Empaquetar en frío, con la máquina ocupada, tarda más que cualquier prueba.
  test.setTimeout(120_000);
  pagina = await prepararPaginaAislada(ENTRADA, SUSTITUTOS);
  const foto = (background: string) => sharp({ create: { width: 900, height: 1200, channels: 3, background } }).png().toBuffer();
  fotos = [
    { name: "maceta.png", mimeType: "image/png", buffer: await foto("#b5651d") },
    { name: "detalle.png", mimeType: "image/png", buffer: await foto("#2e8b57") },
  ];
});

test.beforeEach(async ({ page }) => {
  fallosDePagina = [];
  page.on("pageerror", (fallo) => {
    if (fallo.message !== "NEXT_REDIRECT") fallosDePagina.push(fallo.message);
  });
  pedidos = await abrirPaginaAislada(page, pagina);
  await expect(page.getByRole("heading", { name: "Nueva publicación" })).toBeVisible();
});

test.afterEach(() => {
  expect(fallosDePagina, "ningún error sin atrapar en la página").toEqual([]);
  // Las fotos publicadas no se vuelven a pedir: la ficha no se abre aquí.
  expect(pedidos, "la página no le pide nada a la red").toEqual([]);
});

const informe = (page: Page) =>
  page.evaluate(() => {
    const { subidas, almacen, envios, abrio, reportes } = (window as unknown as Ensayo).ensayo;
    return { subidas, guardadas: Object.keys(almacen), envios, abrio, reportes };
  });

const botonPublicar = (page: Page) => page.getByRole("button", { name: "Publicar", exact: true });
const aviso = (page: Page) => page.getByTestId("publicar-header").getByRole("alert");
const avance = (page: Page) => page.getByTestId("publicar-header").getByRole("status");

/** Llena lo que hace falta para publicar, como lo hace una persona. */
async function llenar(page: Page): Promise<void> {
  await page.getByLabel("Título de la publicación").fill("Maceta de barro");
  await page.getByLabel("Precio (MXN)").fill("250");
  await page.getByRole("button", { name: "Selecciona una categoría" }).click();
  await page.getByPlaceholder("Buscar categoría...").fill("hogar");
  await page.getByRole("button", { name: /^Hogar y Jardín/ }).click();
  await page.getByRole("button", { name: /^Usar la ubicación de tu última publicación/ }).click();
}

/** Elige las dos fotos juntas y acepta el recorte de cada una. */
async function ponerFotos(page: Page): Promise<void> {
  await page.locator('input[type="file"]').setInputFiles(fotos);
  const recortador = page.getByRole("dialog", { name: "Ajustar foto o video" });
  const enElRecortador = recortador.locator("img");
  await expect(enElRecortador).toBeVisible();
  const primera = await enElRecortador.getAttribute("src");
  await recortador.getByRole("button", { name: "Recortar y usar" }).click();

  // La segunda entra en el mismo recortador: hasta que se ve, el botón es todavía el de la primera.
  await expect(page.getByAltText("Preview 1")).toBeVisible();
  await expect(enElRecortador).not.toHaveAttribute("src", primera ?? "");
  await recortador.getByRole("button", { name: "Recortar y usar" }).click();
  await expect(recortador).toBeHidden();
  await expect(page.getByAltText("Preview 2")).toBeVisible();
}

test("publica con dos fotos: dice cuál sube, no deja publicar dos veces y manda la galería en orden", async ({ page }) => {
  await llenar(page);
  await ponerFotos(page);
  await page.evaluate(() => { (window as unknown as Ensayo).ensayo.detenerSubidas = true; });
  const soltar = () => page.evaluate(() => (window as unknown as Ensayo).ensayo.detenidas.shift()?.());

  await botonPublicar(page).click();
  await expect(avance(page)).toHaveText("Subiendo foto 1 de 2");
  await expect(page.getByRole("button", { name: "Publicando…" })).toBeDisabled();
  // Lo que se manda se leyó al tocar el botón: mientras sube, el formulario no se puede cambiar.
  await expect(page.locator("form")).toHaveAttribute("inert", "");
  await soltar();
  await expect(avance(page)).toHaveText("Subiendo foto 2 de 2");
  expect((await informe(page)).envios, "no se publica hasta tener las dos").toEqual([]);
  await soltar();

  await expect.poll(async () => (await informe(page)).abrio, { message: "se abre la ficha de la publicación" }).toEqual([
    "/hogar/maceta-de-barro?from=publication&nueva=1",
  ]);
  const { subidas, guardadas, envios, reportes } = await informe(page);
  expect(subidas.map(({ tipo, quedo }) => ({ tipo, quedo }))).toEqual([
    { tipo: "image/jpeg", quedo: true },
    { tipo: "image/jpeg", quedo: true },
  ]);
  for (const { ruta, bytes } of subidas) {
    expect(ruta, "cada foto va en la carpeta de quien publica").toMatch(/^vendedora\/[0-9a-f-]{36}\.jpg$/);
    expect(bytes).toBeGreaterThan(0);
  }
  expect(guardadas).toEqual(subidas.map(({ ruta }) => ruta));

  expect(envios).toHaveLength(1);
  const direcciones = subidas.map(({ ruta }) => `https://fotos.invalid/${ruta}`);
  expect(JSON.parse(envios[0]?.galeria_imagenes ?? "null")).toEqual(direcciones);
  expect(envios[0]).toMatchObject({
    titulo: "Maceta de barro",
    precio: "250",
    tipo: "producto",
    imagen_principal: direcciones[0],
    ubicacion: "Centro, Puebla",
    ubicacion_precision: "aproximada",
  });
  expect(JSON.parse(envios[0]?.categories ?? "null")).toEqual([{ slug: "hogar", is_primary: true }]);
  expect(reportes).toEqual([]);
});

test("si una foto falla, se dice, no se publica a medias y otro toque las sube y publica", async ({ page }) => {
  await llenar(page);
  await ponerFotos(page);
  await page.evaluate(() => { (window as unknown as Ensayo).ensayo.fallan = [2]; });

  await botonPublicar(page).click();
  await expect(aviso(page)).toContainText("No pudimos subir uno de los archivos. Inténtalo de nuevo.");
  await expect(botonPublicar(page), "se puede volver a tocar").toBeEnabled();
  await expect(avance(page)).toHaveText("");

  const antes = await informe(page);
  expect(antes.envios, "nada se publicó").toEqual([]);
  expect(antes.abrio).toEqual([]);
  expect(antes.guardadas, "la que sí subió no se queda suelta en el almacén").toEqual([]);
  // Lo escrito y las fotos siguen en su sitio.
  await expect(page.getByLabel("Título de la publicación")).toHaveValue("Maceta de barro");
  await expect(page.getByLabel("Precio (MXN)")).toHaveValue("250");
  await expect(page.getByAltText("Preview 1")).toBeVisible();
  await expect(page.getByAltText("Preview 2")).toBeVisible();

  await botonPublicar(page).click();
  await expect.poll(async () => (await informe(page)).abrio).toHaveLength(1);
  await expect(aviso(page)).toHaveCount(0);

  const despues = await informe(page);
  expect(despues.subidas.map(({ quedo }) => quedo)).toEqual([true, false, true, true]);
  expect(despues.envios).toHaveLength(1);
  const galeria = JSON.parse(despues.envios[0]?.galeria_imagenes ?? "null") as string[];
  expect(galeria).toHaveLength(2);
  expect(galeria, "cada foto de la galería está en el almacén, en el orden de la pantalla").toEqual(
    despues.guardadas.map((ruta) => `https://fotos.invalid/${ruta}`),
  );
});

test("si se corta al publicar, otro toque manda la misma publicación sin volver a subir las fotos", async ({ page }) => {
  await llenar(page);
  await ponerFotos(page);
  await page.evaluate(() => { (window as unknown as Ensayo).ensayo.seCortaAlPublicar = true; });

  await botonPublicar(page).click();
  await expect(aviso(page)).toContainText("No pudimos confirmar si se publicó. Vuelve a tocar «Publicar»: no saldrá repetida.");
  expect((await informe(page)).guardadas, "pudo quedar publicada: sus fotos no se quitan").toHaveLength(2);

  await botonPublicar(page).click();
  await expect.poll(async () => (await informe(page)).abrio).toHaveLength(1);
  const { subidas, envios } = await informe(page);
  expect(subidas).toHaveLength(2);
  expect(envios).toHaveLength(2);
  expect(envios[0]?.publicacion_id).toMatch(/^[0-9a-f-]{36}$/);
  expect(envios[1]?.publicacion_id, "el mismo id: el servidor no crea otra igual").toBe(envios[0]?.publicacion_id);
  expect(envios[1]?.galeria_imagenes).toBe(envios[0]?.galeria_imagenes);
});

/** Las miniaturas y el orden en que van, por su imagen. */
function galeria(page: Page) {
  const miniaturas = page.getByAltText(/^Preview \d+$/);
  return { miniaturas, orden: () => miniaturas.evaluateAll((fotos) => fotos.map((foto) => foto.getAttribute("src"))) };
}

test.describe("con el dedo", () => {
  // El dedo está desde que se abre la página: encenderlo después agranda la letra de los campos y las fotos se mueven.
  test.use({ hasTouch: true });

  test("tocar una foto en el centro no la quita, y arrastrada desde ahí cambia de lugar", async ({ page }) => {
    await ponerFotos(page);
    const { miniaturas, orden } = galeria(page);
    const centro = async (i: number) => {
      const caja = await miniaturas.nth(i).boundingBox();
      if (!caja) throw new Error(`no se ve la miniatura ${i + 1}`);
      return { x: caja.x + caja.width / 2, y: caja.y + caja.height / 2 };
    };
    await miniaturas.first().scrollIntoViewIfNeeded();
    const antes = await orden();
    expect(antes).toHaveLength(2);

    await page.evaluate(() => {
      Object.assign(window, { toques: 0 });
      document.addEventListener("click", () => { (window as unknown as { toques: number }).toques += 1; }, true);
    });
    const toques = () => page.evaluate(() => (window as unknown as { toques: number }).toques);

    // Un dedo no es un punto: Chrome le da el toque al botón que quede bajo la yema, aunque su centro caiga afuera.
    const dedo = await page.context().newCDPSession(page);
    const yema = { ...(await centro(0)), radiusX: 20, radiusY: 20 };
    await dedo.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [yema] });
    await dedo.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect.poll(toques, { message: "llegó el toque del dedo" }).toBe(1);
    expect(await orden(), "el toque del dedo no la quita").toEqual(antes);

    const flecha = await centro(0);
    await page.mouse.click(flecha.x, flecha.y);
    await expect.poll(toques, { message: "llegó el clic del ratón" }).toBe(2);
    expect(await orden(), "el clic del ratón no la quita").toEqual(antes);

    const [desde, hasta] = [await centro(0), await centro(1)];
    await page.mouse.move(desde.x, desde.y);
    await page.mouse.down();
    await page.mouse.move(hasta.x, hasta.y, { steps: 10 });
    await page.mouse.up();
    await expect.poll(orden).toEqual([...antes].reverse());
  });
});

test("la X de una foto la quita, con el teclado y con el ratón", async ({ page }) => {
  await ponerFotos(page);
  const { miniaturas, orden } = galeria(page);
  const [, segunda] = await orden();
  const quitar = page.getByRole("button", { name: "Quitar foto", exact: true });
  await quitar.first().focus();
  await page.keyboard.press("Enter");
  await expect.poll(orden).toEqual([segunda]);
  await quitar.click();
  await expect(miniaturas).toHaveCount(0);
});

test("sin fotos pregunta antes de publicar", async ({ page }) => {
  await llenar(page);
  await botonPublicar(page).click();
  const pregunta = page.getByRole("dialog", { name: "¿Publicar sin foto?" });
  await expect(pregunta).toBeVisible();
  expect((await informe(page)).envios).toEqual([]);

  await pregunta.getByRole("button", { name: "Publicar así" }).click();
  await expect.poll(async () => (await informe(page)).envios).toHaveLength(1);
  expect((await informe(page)).envios[0]).toMatchObject({ imagen_principal: "", galeria_imagenes: "[]" });
});
