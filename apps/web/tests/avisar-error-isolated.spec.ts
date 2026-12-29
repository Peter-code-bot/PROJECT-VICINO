/**
 * El aviso flotante con una ventana abierta: quien recibe el toque cuando se enciman. Con los avisos y las ventanas de
 * verdad; las demas pruebas sustituyen los avisos, asi que ahi no se ve.
 *
 * Un dialogo de Radix apaga los toques de todo lo que queda fuera de el, y el aviso queda fuera: el primer toque en
 * «Actualizar» solo cerraba el dialogo. Una ventana hecha a mano no apaga nada, y el aviso le cae encima al boton que
 * hay que volver a tocar.
 */
import { expect, test, type Locator, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import sharp from "sharp";
import { abrirPaginaAislada, empaquetarPagina } from "./helpers/pagina-aislada";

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

/**
 * Dos ventanas hechas a mano, sin red al guardar: la foto de perfil y la cola de solicitudes de una comunidad. Y las
 * opciones de una publicacion, que son un dialogo de Radix con la misma marca (data-modal-open).
 */
const VENTANAS = `
  import { useState } from "react";
  import { createRoot } from "react-dom/client";
  import { Toaster, toast } from "sonner";
  import { AvisoSobreVentana } from "./components/aviso-sobre-ventana";
  import { ComunidadMiembrosDrawer } from "./components/comunidades/comunidad-miembros-drawer";
  import { AvatarWithUpload } from "./components/profile/avatar-with-upload";
  import { PublicationOptionsSheet } from "./components/shared/publication-options-sheet";
  import { avisarError } from "./lib/avisar-error";
  import { MENSAJE_OTRA_VERSION } from "./lib/sin-lanzar";

  const items = Array.from({ length: 9 }, (_, n) => (
    { id: "s" + n, user_id: "u" + n, user_nombre: "Vecina " + n, user_foto: null, mensaje: null, created_at: "2026-12-20T10:00:00Z" }
  ));
  function Pantalla() {
    const [cola, setCola] = useState(false);
    window.abrirCola = () => setCola(true);
    return (
      <>
        <AvisoSobreVentana />
        <AvatarWithUpload userId="ana" currentAvatarUrl={null} displayName="Ana" isOwnProfile />
        <PublicationOptionsSheet trigger={<button type="button">Opciones</button>} share={{ pathname: "/comunidades/c1/p1" }}
          options={[{ label: "Compartir publicación", icon: null, opensShare: true }]} />
        {cola && <ComunidadMiembrosDrawer communityId="c1" nombre="Vecinas" mando miembrosCount={3} solicitudes={{ items, cursor: null }} onClose={() => setCola(false)} />}
        <Toaster richColors position="bottom-center" />
      </>
    );
  }
  window.intentos = 0;
  window.otroAviso = () => avisarError("No se pudo guardar. Intenta de nuevo.");
  window.otraVersion = () => avisarError(MENSAJE_OTRA_VERSION);
  window.avisoFijo = () => toast.error("No se pudo guardar tu foto. Revisa tu conexión e intenta de nuevo.", { duration: Infinity });
  window.avisoBueno = () => toast.success("Enlace copiado");
  window.quitarAvisos = () => toast.dismiss();
  createRoot(document.getElementById("root")).render(<Pantalla />);
`;
const SIN_RED: Record<string, string> = {
  "./publication-options-sheet.module.css": "export default {};",
  "@/lib/observability/reportar": "export const reportarError = () => {};",
  "@/lib/supabase/client": `
    const upload = async () => { window.intentos += 1; return { error: new Error("sin red") }; };
    export const createClient = () => ({
      auth: { getUser: async () => ({ data: { user: { id: "ana" } }, error: null }) },
      storage: { from: () => ({ upload }) },
    });`,
  "@/lib/comunidades/leer-padron": "export const leerPaginaPadron = async () => ({ data: { items: [], cursor: null } });",
  "@/app/(marketplace)/comunidades/actions": `
    export const cargarSolicitudes = async () => ({ items: [], nextCursor: null });
    export const resolverSolicitud = async () => { window.intentos += 1; throw new Error("sin red"); };`,
};
type Accion = "otroAviso" | "otraVersion" | "avisoFijo" | "avisoBueno" | "quitarAvisos" | "abrirCola";

let script: string;
let estilos: string;
let ventanas: string;
let foto: Buffer;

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

  ventanas = await empaquetarPagina(VENTANAS, SIN_RED);
  foto = await sharp({ create: { width: 600, height: 600, channels: 3, background: "#b5651d" } }).png().toBuffer();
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

const avisos = (page: Page): Locator => page.locator("[data-sonner-toast]");
const actualizar = (page: Page): Locator => page.locator("[data-sonner-toast] [data-action]");
const elDeEncima = (page: Page): Locator => page.locator('[data-sonner-toast][data-front="true"]');
const hacer = (page: Page, accion: Accion): Promise<void> =>
  page.evaluate((a) => (window as unknown as Record<Accion, () => void>)[a](), accion);
const intentos = (page: Page): Promise<number> => page.evaluate(() => (window as unknown as { intentos: number }).intentos);

/** El aviso que recibe un toque en ese punto; null si lo recibe otra cosa. */
const avisoQueRecibe = (page: Page, punto: [number, number]): Promise<string | null> =>
  page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest("[data-sonner-toast]")?.textContent ?? null, punto);

/** Espera a que los avisos dejen de moverse. Medio segundo fijo no alcanza con la maquina ocupada. */
async function avisosQuietos(page: Page): Promise<void> {
  await expect(page.locator('[data-sonner-toast][data-mounted="false"]')).toHaveCount(0);
  await avisos(page).evaluateAll(async (todos) => {
    await Promise.allSettled(todos.flatMap((aviso) => aviso.getAnimations()).map((animacion) => animacion.finished));
  });
}

/** Donde esta el boton cuando los avisos ya no se mueven. */
async function centroDelBoton(page: Page): Promise<[number, number]> {
  await avisosQuietos(page);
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
  await hacer(page, "otroAviso");
  await expect(elDeEncima(page)).toHaveText("No se pudo guardar. Intenta de nuevo.");
  expect(await avisoQueRecibe(page, await centroDelBoton(page))).toBeNull();
});

/** Con el dedo, en un telefono de pantalla baja: en uno mas alto el aviso queda debajo de la ventana. */
async function abrirVentanas(page: Page, dedo: boolean): Promise<string[]> {
  if (dedo) await page.setViewportSize({ width: 375, height: 667 });
  return abrirPaginaAislada(page, { script: ventanas, estilos });
}

/** Deja un solo aviso, ya quieto. */
async function soloElAviso(page: Page, accion: Accion): Promise<void> {
  await hacer(page, "quitarAvisos");
  await expect(avisos(page)).toHaveCount(0);
  await hacer(page, accion);
  await expect(avisos(page)).toHaveCount(1);
  await avisosQuietos(page);
}

/** Un punto del boton que el aviso tapa. */
async function puntoTapado(page: Page, boton: Locator): Promise<[number, number]> {
  await avisosQuietos(page);
  const [b, a] = [await boton.boundingBox(), await avisos(page).boundingBox()];
  if (!b || !a) throw new Error("falta el boton o el aviso en la pantalla");
  const [arriba, abajo] = [Math.max(b.y, a.y), Math.min(b.y + b.height, a.y + a.height)];
  expect(abajo - arriba, "el aviso sale encima del boton: si no, esto no prueba nada").toBeGreaterThan(4);
  return [b.x + b.width / 2, (arriba + abajo) / 2];
}

async function elegirFoto(page: Page): Promise<Locator> {
  await page.locator('input[type="file"]').setInputFiles({ name: "foto.png", mimeType: "image/png", buffer: foto });
  const guardar = page.getByRole("dialog", { name: "Ajusta tu foto de perfil" }).getByRole("button", { name: "Guardar foto" });
  await expect(guardar).toBeEnabled();
  return guardar;
}

test("con la ventana de la foto abierta, el aviso no detiene el segundo toque en Guardar foto ni se queda ahi", async ({ page }, testInfo) => {
  const dedo = testInfo.project.name === "mobile";
  const pedidos = await abrirVentanas(page, dedo);
  const guardar = await elegirFoto(page);
  await (dedo ? guardar.tap() : guardar.click());
  await expect(avisos(page)).toHaveText("No se pudo guardar tu foto. Revisa tu conexión e intenta de nuevo.");

  const punto = await puntoTapado(page, guardar);
  expect(await avisoQueRecibe(page, punto), "donde se enciman, el toque es del boton").toBeNull();
  await (dedo ? page.touchscreen.tap(...punto) : page.mouse.click(...punto));
  await expect.poll(() => intentos(page), { message: "la foto se vuelve a subir" }).toBe(2);
  // Con el raton o el dedo encima, el aviso detiene su reloj y no se va.
  if (!dedo) await page.mouse.move(punto[0] + 1, punto[1]);
  await expect(avisos(page)).toHaveCount(0, { timeout: 8_000 });
  expect(pedidos, "nada sale a la red").toEqual([]);
});

test("en la cola de solicitudes, la fila que se quita y vuelve porque fallo recibe el segundo toque", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "mobile", "En la computadora el aviso queda lejos de esos botones");
  await abrirVentanas(page, true);
  await hacer(page, "abrirCola");
  // La de mas abajo a la vista: encima de ella sale el aviso.
  const nombre = await page.getByRole("button", { name: /^Aceptar a/ }).evaluateAll(
    (todos) => todos.filter((boton) => boton.getBoundingClientRect().bottom < innerHeight).at(-1)?.getAttribute("aria-label") ?? "",
  );
  const aceptar = page.getByRole("button", { name: nombre, exact: true });
  await aceptar.tap();
  await expect(avisos(page)).toHaveCount(1);
  await page.touchscreen.tap(...(await puntoTapado(page, aceptar)));
  await expect.poll(() => intentos(page), { message: "se vuelve a intentar" }).toBe(2);
});

test("con la ventana de la foto abierta, Actualizar recibe el toque solo mientras se ve", async ({ page }, testInfo) => {
  let cargas = 0;
  page.on("load", () => (cargas += 1));
  await abrirVentanas(page, testInfo.project.name === "mobile");
  await (await elegirFoto(page)).click();
  await expect(avisos(page)).toHaveCount(1);
  await hacer(page, "otraVersion");
  await expect(actualizar(page)).toHaveText("Actualizar");
  await hacer(page, "otroAviso");
  await expect(elDeEncima(page)).toHaveText("No se pudo guardar. Intenta de nuevo.");
  await page.mouse.move(5, 5); // Con el ratón encima los avisos se separan y no se van.
  await expect(elDeEncima(page)).toHaveAttribute("data-expanded", "false");
  await avisosQuietos(page);
  const seToca = await actualizar(page).evaluate((boton) => {
    const { left, top, width, height } = boton.getBoundingClientRect();
    return [0.1, 0.5, 0.9].flatMap((x) => [0.1, 0.5, 0.9].map((y) => document.elementFromPoint(left + x * width, top + y * height)))
      .some((quien) => quien !== null && boton.contains(quien));
  });
  expect(seToca, "detras de otro aviso no se ve").toBe(false);

  await expect(avisos(page)).toHaveCount(1, { timeout: 8_000 });
  await page.touchscreen.tap(...(await centroDelBoton(page)));
  await expect.poll(() => cargas, { message: "la pagina se vuelve a cargar" }).toBe(2);
});

test("con la ventana de la foto abierta, el raton separa los avisos y Actualizar se alcanza aunque otro lo tape", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === "mobile", "Con el dedo los avisos no se separan");
  let cargas = 0;
  page.on("load", () => (cargas += 1));
  await abrirVentanas(page, false);
  await (await elegirFoto(page)).click();
  await expect(avisos(page)).toHaveCount(1);
  await hacer(page, "otraVersion");
  await expect(actualizar(page)).toHaveText("Actualizar");
  await hacer(page, "otroAviso");
  await avisosQuietos(page);
  const encima = await elDeEncima(page).boundingBox();
  if (!encima) throw new Error("el aviso no esta en la pantalla");
  await page.mouse.move(encima.x + encima.width / 2, encima.y + encima.height / 2);
  await expect(elDeEncima(page)).toHaveAttribute("data-expanded", "true");
  await avisosQuietos(page);
  await page.mouse.click(...(await centroDelBoton(page)));
  await expect.poll(() => cargas, { message: "la pagina se vuelve a cargar" }).toBe(2);
});

test("lo demas que tapa el aviso no recibe el toque: ni Cancelar ni el fondo cierran la ventana", async ({ page }, testInfo) => {
  const dedo = testInfo.project.name === "mobile";
  const tocar = (x: number, y: number) => (dedo ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
  const cancelar = page.getByRole("dialog", { name: "Ajusta tu foto de perfil" }).getByRole("button", { name: "Cancelar" });
  await abrirVentanas(page, dedo);
  // Con otra ventana debajo y habiendo cancelado una vez: lo que se toco en una no cuenta en la que sigue.
  await hacer(page, "abrirCola");
  await elegirFoto(page);
  await cancelar.click();
  await expect(cancelar).toHaveCount(0);
  const guardar = await elegirFoto(page);
  // Ni lo que no tiene nombre: el fondo tampoco lo tiene.
  await page.getByRole("heading", { name: "Ajusta tu foto de perfil" }).click();
  await guardar.click();
  await expect(avisos(page)).toHaveCount(1);
  await soloElAviso(page, "avisoFijo");
  await page.evaluate(() => {
    const cuenta = window as unknown as { clics: number };
    cuenta.clics = 0;
    for (const quien of [window, document]) quien.addEventListener("click", () => (cuenta.clics += 1), true);
  });
  const enCancelar = await puntoTapado(page, cancelar);
  const [boton, aviso] = [await cancelar.boundingBox(), await avisos(page).boundingBox()];
  if (!boton || !aviso) throw new Error("falta el boton o el aviso en la pantalla");
  const enElFondo: [number, number] = [aviso.x + aviso.width / 2, aviso.y + aviso.height - 4];
  const debajo = ([x, y]: number[]) => document.elementFromPoint(x!, y!)?.closest("button, [data-modal-open]")?.localName;
  expect([await page.evaluate(debajo, enCancelar), await page.evaluate(debajo, enElFondo)], "lo que tapa el aviso").toEqual(["button", "div"]);

  await tocar(...enCancelar);
  expect(await cancelar.count(), "tocar el aviso encima de Cancelar no cancela").toBe(1);
  await tocar(...enElFondo);
  expect(await cancelar.count(), "tocar el aviso encima del fondo no cierra").toBe(1);
  expect(await page.evaluate(() => (window as unknown as { clics: number }).clics), "nadie mas ve esos toques: ni las metricas").toBe(0);
  // Donde no lo tapa, o con un lector de pantalla (detail 0), Cancelar cancela como siempre.
  if (dedo) await tocar(enCancelar[0], boton.y + 6);
  else await cancelar.dispatchEvent("click", { detail: 0, clientX: enCancelar[0], clientY: enCancelar[1] });
  await expect(cancelar).toHaveCount(0);
  expect(readFileSync(path.join(web, "app/layout.tsx"), "utf8"), "y la app lo lleva en todas las pantallas").toContain("<AvisoSobreVentana />");
});

test("en un dialogo de Radix, lo que tapa el aviso recibe el toque desde la primera vez, como siempre", async ({ page }, testInfo) => {
  const dedo = testInfo.project.name === "mobile";
  await abrirVentanas(page, dedo);
  await page.getByRole("button", { name: "Opciones" }).click();
  await page.getByRole("button", { name: "Compartir publicación" }).click();
  await soloElAviso(page, "avisoFijo");
  const punto = await puntoTapado(page, page.getByRole("dialog").getByRole("button", { name: "Copiar enlace" }));
  await (dedo ? page.touchscreen.tap(...punto) : page.mouse.click(...punto));
  await expect(elDeEncima(page), "se copia, o se dice que no se pudo").toHaveText(/enlace/i);
});

test("el boton de la camara dice para que es, en el telefono y en la computadora", async ({ page }, testInfo) => {
  await abrirVentanas(page, testInfo.project.name === "mobile");
  await expect(page.getByRole("button", { name: "Cambiar foto de perfil", exact: true })).toBeVisible();
});

test("sin ventana, si en ella no se ha tocado nada o si no es de error, el aviso recibe los toques, como siempre", async ({ page }, testInfo) => {
  await abrirVentanas(page, testInfo.project.name === "mobile");
  const recibe = async (accion: Accion) => {
    await soloElAviso(page, accion);
    const caja = await avisos(page).boundingBox();
    if (!caja) throw new Error("el aviso no esta en la pantalla");
    return (await avisoQueRecibe(page, [caja.x + caja.width / 2, caja.y + caja.height / 2])) ?? "lo de atras";
  };
  expect(await recibe("avisoFijo"), "sin ventana").toMatch(/^No se pudo guardar tu foto/);
  const guardar = await elegirFoto(page);
  expect(await recibe("avisoFijo"), "recien abierta").toMatch(/^No se pudo guardar tu foto/);

  await hacer(page, "quitarAvisos");
  // El que sale al guardar dice lo mismo: sin esto, la espera de abajo se conforma con el que se está yendo.
  await expect(avisos(page)).toHaveCount(0);
  await guardar.click();
  await expect(elDeEncima(page)).toHaveText(/^No se pudo guardar tu foto/);
  expect(await recibe("avisoBueno"), "si no es de error").toBe("Enlace copiado");
  // En sus esquinas redondas no hay aviso: ahí el toque es de lo que está debajo, y le llega.
  const cancelar = page.getByRole("dialog", { name: "Ajusta tu foto de perfil" }).getByRole("button", { name: "Cancelar" });
  const caja = await avisos(page).boundingBox();
  if (!caja) throw new Error("el aviso no esta en la pantalla");
  await cancelar.dispatchEvent("click", { detail: 1, clientX: Math.ceil(caja.x), clientY: Math.ceil(caja.y) });
  await expect(cancelar).toHaveCount(0);
});
