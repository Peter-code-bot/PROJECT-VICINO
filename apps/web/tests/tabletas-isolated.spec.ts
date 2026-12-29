/**
 * El marco de la app en una tableta: el layout de (marketplace) entero, con su cabecera, su menú lateral y su barra de
 * abajo, y dentro las pantallas con algo pegado arriba o abajo. Sin servidor, sin cuentas y sin red, como
 * app-movil-isolated.spec.ts.
 *
 * En vertical lleva la cabecera y la barra de abajo del teléfono; en horizontal, el menú lateral. Lo decide el bloque
 * «.shell-» de globals.css, no el ancho: con `md:`, en vertical «Regresar» quedaba debajo de la cabecera y el campo de
 * comentar, debajo de la barra, y ninguno se podía tocar; en horizontal, lo de arriba quedaba debajo de la hora.
 */
import { expect, test, type Locator, type Page } from "@playwright/test";
import { abrirPaginaAislada, prepararPaginaAislada, type PaginaAislada } from "./helpers/pagina-aislada";

/** Lo que tapan la hora y la barra de gestos. La página lo sabe por env(safe-area-inset-*), que Chrome simula. */
const HORA = 48;
const GESTOS = 24;
/** La fila de la cabecera del teléfono. */
const CABECERA = 56;

const ACCION = "module.exports = Object.create(new Proxy({}, { get: () => async () => ({}) }));";
const NADA = "export default () => null;";

const SUSTITUTOS: Record<string, string> = {
  "next/headers": `
    export const cookies = async () => ({ get: () => undefined });
    export const headers = async () => new Headers({ "x-vicino-legal-confirmed": "ana" });`,
  "next/link": `
    export const useLinkStatus = () => ({ pending: false });
    export default function Link({ prefetch, scroll, replace, onNavigate, ...props }) { return <a {...props} />; }`,
  "next/navigation": `
    const router = { push() {}, replace() {}, refresh() {}, back() {}, prefetch() {} };
    export const useRouter = () => router;
    export const usePathname = () => window.location.pathname;
    export const useSearchParams = () => new URLSearchParams();
    export const redirect = (ruta) => { throw new Error("redirect a " + ruta); };
    export const notFound = () => redirect("404");`,
  "@sentry/nextjs": ACCION,
  "@/lib/supabase/server": `
    const FILAS = {
      mi_perfil: { nombre: "Ana", es_vendedor: true, has_seen_onboarding: true },
      purchase_requests: {
        id: "s1", buyer_id: "eva", title: "Busco una maceta", status: "open", expires_at: "2099-01-01T00:00:00Z",
        profiles: { nombre: "Eva" },
      },
    };
    // Cualquier filtro sigue siendo la misma consulta; al esperarla, contesta la fila de esa tabla o función.
    const consulta = (de) => new Proxy({}, { get: (_, que) => que === "then"
      ? (listo) => listo({ data: de === "avisos_legales_pendientes" ? window.avisos : FILAS[de] ?? [], error: null })
      : () => consulta(de) });
    export const createClient = async () => ({
      auth: { getUser: async () => ({ data: { user: { id: "ana" } } }) }, from: consulta, rpc: consulta,
    });`,
  "@/lib/supabase/client": `
    export const createClient = () => ({ auth: {
      getSession: async () => ({ data: { session: null } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    } });`,
  "@/lib/rate-limit": ACCION.replace("({})", "({ ok: true })"),
  "@/lib/chat/nucleos/no-leidos": ACCION,
  "@/lib/observability/reportar": ACCION,
  "@/components/layout/chat-unread-provider": "export const ChatUnreadProvider = ({ children }) => children; export const useChatUnread = () => 0;",
  "@/components/layout/notification-unread-provider":
    "export const NotificationUnreadProvider = ({ children }) => children; export const useNotificationUnread = () => 0;",
  "@/components/cuentas/registro-cuenta-activa": "export const RegistroCuentaActiva = () => null;",
  "@/components/cuentas/hoja-cuentas": "export const HojaCuentas = () => null;",
  "@/components/home/hoja-de-zona": "export const HojaDeZona = () => null;",
  "@/components/legal/cambio-legal-en-pantalla": "export const CambioLegalEnPantalla = () => null;",
  "@/components/shared/publication-options-sheet": "export const PublicationOptionsSheet = () => null;",
  "@/components/map/delivery-map": NADA,
  "@/components/map/location-picker": NADA,
  "@/components/map/apple-map-container": NADA,
  // Sin Apple Maps, el mapa ofrece un botón hasta abajo: «Ver publicaciones de esta zona».
  "@/hooks/use-mapkit": "export const useMapKit = () => ({ isReady: true, isAvailable: false });",
  "@/lib/geo/apple-geocoder": ACCION,
  "@/lib/comunidades/descartar-fotos": ACCION,
  "@/lib/media/prepare-product-video": ACCION,
  "./actions": ACCION,
  "./editar/actions": ACCION,
  "@/app/actions": ACCION,
  "@/app/actions/purchase-request": ACCION,
  "@/app/(marketplace)/chat/actions": ACCION,
  "@/app/(marketplace)/comunidades/acciones-muro": ACCION,
  "@/app/(marketplace)/comunidades/actions": ACCION,
  "@/app/(marketplace)/favoritos/actions": ACCION,
  "@/app/(marketplace)/reviews/actions": ACCION,
  "@/app/(marketplace)/vender/actions": ACCION,
  "@/app/(marketplace)/vender/guardar-galeria": ACCION,
  "@/lib/atribucion/actions": ACCION,
};

const ENTRADA = `
  import { createRoot } from "react-dom/client";
  import ChatDetailLayout from "./app/(marketplace)/chat/[id]/layout";
  import MarketplaceLayout from "./app/(marketplace)/layout";
  import { MapExplorer } from "./app/(marketplace)/mapa/map-explorer";
  import { ProfileForm } from "./app/(marketplace)/perfil/profile-form";
  import SolicitudDetailPage from "./app/(marketplace)/solicitudes/[id]/page";
  import { ProductForm } from "./app/(marketplace)/vender/product-form";
  import { MoverCentroSheet } from "./components/comunidades/admin/mover-centro-sheet";
  import { HiloPublicacion } from "./components/comunidades/hilo-publicacion";
  import { ChangeLocationSheet } from "./components/home/change-location-sheet";
  import { ProductDetailDesktop } from "./components/product/product-detail-desktop";
  import { ProductDetailMobile } from "./components/product/product-detail-mobile";
  import { queryFromMapParams } from "./lib/geo/publication-map";

  const FICHA = {
    product: {
      id: "p1", titulo: "Maceta de barro", categoria: "hogar", tipo: "producto", estatus: "pausado", creador_id: "eva", created_at: "2026-12-01T00:00:00Z",
      // Más fotos que texto: así la columna de la derecha se queda pegada mientras pasan.
      galeria_imagenes: Array.from({ length: 9 }, (_, i) => "/foto-" + i + ".jpg"), gallery_sizes: Array.from({ length: 9 }, () => ({ colSpan: 3, rowSpan: 2 })),
    },
    seller: { id: "eva", nombre: "Eva" }, user: { id: "ana" }, reviews: [], coupons: [],
  };
  const COMENTARIOS = Array.from({ length: 20 }, (_, i) => ({ id: "k" + i, author_id: "eva", author_nombre: "Eva", cuerpo: "Hola", created_at: "2026-12-01T00:00:00Z" }));
  const PANTALLAS = {
    "/perfil/editar": () => <div className="mx-auto max-w-lg px-4 py-6"><ProfileForm userId="ana" profile={{ nombre: "Ana" }} activeProductCount={0} /></div>,
    "/solicitudes/s1": () => SolicitudDetailPage({ params: Promise.resolve({ id: "s1" }), searchParams: Promise.resolve({}) }),
    "/vender": () => <div className="mx-auto max-w-2xl px-4 py-6"><ProductForm userId="ana" /></div>,
    // Las dos fichas están siempre en la página, y el ancho dice cuál se ve ([categoria]/[slug]/page.tsx).
    "/hogar/maceta": () => <><div className="md:hidden"><ProductDetailMobile {...FICHA} /></div><div className="hidden md:block"><ProductDetailDesktop {...FICHA} /></div></>,
    "/chat/c1": () => <ChatDetailLayout><p>Hola</p></ChatDetailLayout>,
    "/comunidades/c1/publicacion/p1": () => <HiloPublicacion post={{ id: "p1", community_id: "c1" }} comentarios={COMENTARIOS} cursor={null}
      currentUser={{ id: "ana", nombre: "Ana" }} puedoComentar encabezado={<h1>Publicación</h1>} />,
    "/mapa": () => <MapExplorer viewerScope="ana" initialQuery={queryFromMapParams({}, null, 10000)} initialCenter={null} />,
    "/": () => <ChangeLocationSheet open onClose={() => {}} />,
    "/comunidades/c1/administrar": () => <MoverCentroSheet open onClose={() => {}} communityId="c1" centro={{ lat: 19.04, lng: -98.2 }} />,
  };
  // Lo que hace falta para que la página baje, que en una tableta casi todo cabe sin bajar. Estas ya miden lo suyo.
  const SIN_RELLENO = ["/chat/c1", "/comunidades/c1/publicacion/p1"];
  window.montar = async (ruta, avisos) => {
    window.avisos = avisos;
    history.replaceState(null, "", ruta);
    const pantalla = await PANTALLAS[ruta]();
    const relleno = SIN_RELLENO.includes(ruta) ? null : <div style={{ height: 2000 }} />;
    createRoot(document.getElementById("root")).render(await MarketplaceLayout({ children: <>{pantalla}{relleno}</> }));
  };
`;

type Ventana = Window & { montar: (ruta: string, avisos: object[]) => Promise<void> };

const franjaPausada = (page: Page) => page.getByRole("status").filter({ hasText: "pausada", visible: true });

/** De cada barra pegada, algo que se toca o se lee. */
const BARRAS: Array<{ pantalla: string; ruta: string; de: (page: Page) => Locator }> = [
  { pantalla: "Editar perfil", ruta: "/perfil/editar", de: (page) => page.getByRole("button", { name: "Volver al perfil" }) },
  { pantalla: "una solicitud", ruta: "/solicitudes/s1", de: (page) => page.getByRole("link", { name: "Volver a solicitudes" }) },
  { pantalla: "Vender", ruta: "/vender", de: (page) => page.getByTestId("volver-vender-btn") },
  { pantalla: "una ficha pausada", ruta: "/hogar/maceta", de: franjaPausada },
];

const HOJAS = [
  { hoja: "Cambiar ubicación", ruta: "/" },
  { hoja: "Mover el centro de la comunidad", ruta: "/comunidades/c1/administrar" },
];

const TACTIL = { isMobile: true, hasTouch: true };
/** El menú lateral. */
const MENU = 256;

let pagina: PaginaAislada;

test.beforeAll(async () => {
  // Empaquetar en frío, con la máquina ocupada, tarda más que cualquier prueba.
  test.setTimeout(120_000);
  pagina = await prepararPaginaAislada(ENTRADA, SUSTITUTOS);
});

async function abrir(page: Page, ruta: string, avisos: object[] = []): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: HORA, topMax: HORA, bottom: GESTOS, bottomMax: GESTOS } });
  await abrirPaginaAislada(page, pagina);
  // Con viewport-fit=cover, como app/layout.tsx.
  await page.locator("meta[name=viewport]").evaluate((meta) => meta.setAttribute("content", "width=device-width, initial-scale=1, viewport-fit=cover"));
  await page.evaluate(([cual, pendientes]) => (window as unknown as Ventana).montar(cual, pendientes), [ruta, avisos] as const);
}

/** Dónde empieza la barra pegada que lleva ese elemento, y si el toque en su centro le llega. */
const comoQueda = (elemento: Locator) =>
  elemento.evaluate((el) => {
    let barra: Element | null = el;
    while (barra && getComputedStyle(barra).position !== "sticky") barra = barra.parentElement;
    const { left, top, width, height } = el.getBoundingClientRect();
    return { barra: barra?.getBoundingClientRect().top, seToca: el.contains(document.elementFromPoint(left + width / 2, top + height / 2)) };
  });

/** Hasta dónde se ve la pantalla: donde empieza la barra de abajo o, si no hay, el final de la ventana. */
const finDeLaPantalla = (page: Page) =>
  page.evaluate(() => {
    const barra = document.querySelector(".shell-barra-inferior")?.getBoundingClientRect();
    return barra?.height ? barra.top : innerHeight;
  });

for (const { ventana, arriba, menu, ...opciones } of [
  { ventana: "tableta en vertical", viewport: { width: 800, height: 1280 }, ...TACTIL, arriba: HORA + CABECERA, menu: 0 },
  { ventana: "tableta en horizontal", viewport: { width: 1280, height: 800 }, ...TACTIL, arriba: HORA, menu: MENU },
  { ventana: "teléfono", viewport: { width: 375, height: 812 }, ...TACTIL, arriba: HORA + CABECERA, menu: 0 },
  // Una computadora no tiene la hora encima de la página: ahí no se deja hueco nunca.
  { ventana: "computadora", viewport: { width: 1280, height: 800 }, arriba: 0, menu: MENU },
]) {
  test.describe(ventana, () => {
    test.use(opciones);

    for (const { pantalla, ruta, de } of BARRAS) {
      test(`al bajar, la barra de ${pantalla} queda justo debajo de lo que haya arriba y se puede tocar`, async ({ page }) => {
        await abrir(page, ruta);
        const elemento = de(page);
        await expect(elemento).toBeVisible();
        await page.evaluate(() => scrollTo({ top: 100, behavior: "instant" }));
        expect(await comoQueda(elemento)).toEqual({ barra: arriba, seToca: true });
      });
    }

    test("la caja de comentar queda arriba de la barra de abajo y al lado del menú, y no tapa el último comentario", async ({ page }) => {
      await abrir(page, "/comunidades/c1/publicacion/p1");
      const caja = page.locator(".fixed", { has: page.getByPlaceholder("Escribe un comentario") });
      await expect(caja).toBeVisible();
      const { x, y, height } = (await caja.boundingBox())!;
      expect(y + height).toBeLessThanOrEqual(await finDeLaPantalla(page));
      expect(x).toBe(menu);

      // Con una foto puesta, la caja crece hacia arriba.
      await caja.locator("input[type=file]").setInputFiles({ name: "foto.png", mimeType: "image/png", buffer: Buffer.from("foto") });
      await expect(caja.getByRole("listitem")).toBeVisible();
      await page.evaluate(() => scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" }));
      expect((await comoQueda(page.getByRole("button", { name: "Reportar" }).last())).seToca).toBe(true);
    });

    test("el mapa abre con su botón de abajo a la vista, arriba de la barra", async ({ page }) => {
      await abrir(page, "/mapa");
      const boton = page.getByRole("link", { name: "Ver publicaciones de esta zona" });
      await expect(boton).toBeVisible();
      const { y, height } = (await boton.boundingBox())!;
      expect(y + height).toBeLessThanOrEqual(await finDeLaPantalla(page));
    });

    for (const { hoja, ruta } of HOJAS) {
      test(`la hoja «${hoja}» empieza en la orilla, o donde acaba el menú, y no deja tocar lo de atrás`, async ({ page }) => {
        await abrir(page, ruta);
        const caja = page.getByRole("dialog", { name: hoja });
        await expect(caja).toBeVisible();
        // A esa altura va el logo, que lleva a Inicio.
        expect(await page.evaluate((x) => document.elementFromPoint(x, 80)?.closest("header, main")?.tagName, menu + 20)).toBeUndefined();
        expect((await caja.boundingBox())!.x).toBe(menu);
      });
    }
  });
}

test.describe("tableta grande en vertical", () => {
  test.use({ viewport: { width: 1024, height: 1366 }, ...TACTIL });

  test("en la ficha, la columna que acompaña a las fotos se pega debajo de la franja, y no detrás", async ({ page }) => {
    await abrir(page, "/hogar/maceta");
    const franja = franjaPausada(page);
    await expect(franja).toBeVisible();
    await page.evaluate(() => scrollTo({ top: 600, behavior: "instant" }));
    const { y, height } = (await franja.boundingBox())!;
    const columna = await comoQueda(page.getByRole("heading", { name: "Maceta de barro" }).filter({ visible: true }));
    expect(columna.barra).toBeGreaterThanOrEqual(Math.max(HORA + CABECERA, y + height));
    expect(columna.seToca).toBe(true);
  });
});

test.describe("la hora en una tableta en horizontal", () => {
  test.use({ viewport: { width: 1280, height: 800 }, ...TACTIL });

  test("al abrir no tapa nada, y al bajar nada pasa por detrás", async ({ page }) => {
    const aviso = { documento: "terminos", version: "9.9", resumen: "Cambian los plazos.", vigente_desde: "2099-01-01T06:00:00Z" };
    await abrir(page, "/solicitudes/s1", [aviso]);
    // Lo primero de la columna: el aviso legal va encima de la pantalla.
    expect((await page.getByRole("button", { name: "Cerrar el aviso" }).boundingBox())!.y).toBeGreaterThanOrEqual(HORA);

    await page.evaluate(() => scrollTo({ top: 100, behavior: "instant" }));
    const cabecera = page.locator(".shell-cabecera-movil");
    expect(await cabecera.evaluate((el, y) => el.contains(document.elementFromPoint(innerWidth / 2, y)), HORA - 1)).toBe(true);
    // Solo el hueco: la app del iPad dibujaría su cápsula sobre los botones que encontrara aquí (CromoNativo.swift).
    await expect(cabecera.locator("a, button").filter({ visible: true })).toHaveCount(0);
  });

  test("la conversación sigue de orilla a orilla: ya deja ella el hueco de la hora", async ({ page }) => {
    await abrir(page, "/chat/c1");
    const conversacion = page.getByText("Hola");
    await expect(conversacion).toBeVisible();
    expect((await conversacion.boundingBox())!.y).toBe(0);
  });
});
