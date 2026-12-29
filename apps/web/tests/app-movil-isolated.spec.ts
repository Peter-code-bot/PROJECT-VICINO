/**
 * La web en el telefono, sin servidor: el boton Atras de Android, el zoom y las barras del sistema.
 *
 * Se monta el CapacitorInit REAL con el puente nativo sustituido. El doble de
 * @capacitor/app guarda el oyente de "backButton", y `atras()` lo llama igual
 * que lo hace la app cuando la persona toca Atras.
 */
import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { abrirPaginaAislada, prepararPaginaAislada, type PaginaAislada } from "./helpers/pagina-aislada";

test.use({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });

const requireLocal = createRequire(path.resolve(__dirname, "../package.json"));
const esbuild = requireLocal(requireLocal.resolve("esbuild", { paths: [requireLocal.resolve("tsx")] })) as {
  build: (opciones: object) => Promise<{ outputFiles: Array<{ path: string; text: string }> }>;
};

interface Constructor {
  onResolve: (filtro: { filter: RegExp }, cb: (args: { path: string }) => { path: string; namespace: string }) => void;
  onLoad: (filtro: { filter: RegExp; namespace: string }, cb: (args: { path: string }) => object) => void;
}

type Ventana = Window & {
  montar: (cual: string) => void;
  atrasNativo?: (estado: { canGoBack: boolean }) => Promise<void>;
  regresos: number;
  rutas: string[];
  responderReporte: () => void;
};

/** Fronteras que un navegador suelto no tiene: el puente nativo, Next y el servidor. */
const STUBS: Record<string, string> = {
  "@capacitor/core": `export const Capacitor={isNativePlatform:()=>true,getPlatform:()=>'android'};
    export const SystemBars={setStyle:async()=>{}};export const SystemBarsStyle={Dark:'DARK',Light:'LIGHT'};`,
  "@capacitor/app": `export const App={getLaunchUrl:async()=>null,exitApp:async()=>{},
    addListener:async(evento,fn)=>{if(evento==='backButton')window.atrasNativo=fn;return {remove:async()=>{}}}};`,
  "@capacitor/splash-screen": "export const SplashScreen={hide:async()=>{}};",
  "@capacitor/status-bar": "export const StatusBar={setStyle:async()=>{},setBackgroundColor:async()=>{}};export const Style={Dark:'DARK',Light:'LIGHT'};",
  "@capacitor/keyboard": "export const Keyboard={addListener:async()=>({remove:async()=>{}})};",
  "@capacitor/browser": "export const Browser={close:async()=>{}};",
  "@capacitor/haptics": "export const ImpactStyle={Light:'LIGHT'};export const Haptics={impact:async()=>{}};",
  "@/lib/realtime/pausa-en-segundo-plano": "export const iniciarPausaNativa=()=>({remove:async()=>{}});",
  "@/lib/realtime/canales-gestionados": "export const canalesGestionados=()=>[];",
  "@/lib/supabase/client": "export const createClient=()=>({});",
  "@/lib/comunidades/media": `export const FIRMA_TTL_SEGUNDOS=3600;export const leerImagenes=(v)=>v??[];
    export const firmarImagenesComunidad=async(_c,rutas)=>new Map(rutas.map(r=>[r,'https://fotos.invalid/'+r]));`,
  "@/app/(marketplace)/comunidades/actions": "export const alternarLike=async()=>({});export const eliminarPublicacion=async()=>({});",
  "@/app/(marketplace)/comunidades/acciones-muro": "export const fijarPublicacion=async()=>({});export const establecerPublicacionGuardada=async()=>({});",
  "./eventos/evento-tarjeta": "export const EventoTarjeta=()=>null;",
  "@/components/auth/muro-sesion": "export const useMuroSesion=()=>({pedirSesion:()=>true});",
  "@sentry/react": "export const captureException=()=>{};",
  "@/app/(marketplace)/reviews/actions": "export const loadSellerReviews=async()=>({success:false,error:'Sin servidor'});",
  // Los dos dialogos de admin solo se abren y se cierran: vale cualquier accion, tambien las futuras.
  "./actions": "module.exports=Object.create(new Proxy({},{get:()=>async()=>({})}));",
  "next/navigation": `const router={prefetch:()=>{},push:(ruta)=>window.rutas.push(ruta),refresh:()=>window.rutas.push('recargar')};
    export const useRouter=()=>router;export const usePathname=()=>'/';export const useSearchParams=()=>new URLSearchParams();`,
  "next/link": "import React from 'react';export default function Link({prefetch,...p}){return React.createElement('a',p)}",
  "next/image": "import React from 'react';export default function Image({fill,priority,...p}){return React.createElement('img',p)}",
};

const ENTRADA = `
  import React,{useState} from 'react';import {createRoot} from 'react-dom/client';import {flushSync} from 'react-dom';
  import {CapacitorInit} from './components/capacitor-init';
  import {MessagePhotos} from './app/(marketplace)/chat/[id]/message-photos';
  import {ImagenesPublicacion} from './components/comunidades/post-card';
  import {ReportModal} from './components/moderation/report-modal';
  import {ReportMenuButton} from './components/moderation/report-menu-button';
  import {RankingHeader} from './components/rankings/ranking-header';
  import {ProductReviewsDrawer} from './components/product/product-reviews-drawer';
  import {ReportRowActions} from './app/admin/moderation/report-row-actions';
  import {RoleActions} from './app/admin/users/role-actions';
  import {PageSwipeWrapper} from './components/layout/page-swipe-wrapper';
  import {PullToRefreshWrapper} from './components/layout/pull-to-refresh-wrapper';
  import {OnboardingViewport} from './components/onboarding/onboarding-shell';
  const FOTOS=[{type:'image',path:'uno.jpg',w:800,h:600},{type:'image',path:'dos.jpg',w:800,h:600}];
  const FIRMAS=new Map(FOTOS.map(f=>[f.path,'https://fotos.invalid/'+f.path]));
  function Reporte(){const [abierto,setAbierto]=useState(false);
    return <><button onClick={()=>setAbierto(true)}>Reportar</button>
      <ReportModal open={abierto} onClose={()=>setAbierto(false)} targetType="user" targetId="u1" targetLabel="@ana"/></>;}
  const RESENA={id:'r1',rating:2,comentario:'Llegó tarde',created_at:'2026-10-22',review_type:'buyer_to_seller',reviewer_id:'ana',respuesta:null,
    respuesta_fecha:null,is_verified:false,origen:'venta',sale_confirmation_id:null,profiles:{nombre:'Ana',foto:null},products_services:null};
  function Resenas(){const [abierto,setAbierto]=useState(false);
    return <><button onClick={()=>setAbierto(true)}>Ver reseñas</button>
      <ProductReviewsDrawer open={abierto} onClose={()=>setAbierto(false)} reviews={[RESENA]} averageRating={2} reviewsCount={1}
        sellerName="Tienda verde" sellerAvatar={null} currentUserId="luis" currentProductId="p1"/></>;}
  const Pestanas=()=><PullToRefreshWrapper><PageSwipeWrapper isVendedor={false}><div style={{height:2000}}>Inicio</div></PageSwipeWrapper></PullToRefreshWrapper>;
  const Campos=()=><><input aria-label="xs" className="text-xs"/><input aria-label="sm" className="text-sm"/>
    <select aria-label="lista" className="text-sm"/><textarea aria-label="texto" className="text-sm"/>
    <label className="text-sm"><input aria-label="heredado"/></label><input aria-label="codigo" className="text-2xl"/></>;
  const PANTALLAS={pestanas:Pestanas,campos:Campos,
    alta:()=><OnboardingViewport><p>Paso 1</p></OnboardingViewport>,
    chat:()=><MessagePhotos adjuntos={FOTOS} firmas={FIRMAS} esPropio={false}/>,
    comunidad:()=><ImagenesPublicacion rutas={['uno.jpg','dos.jpg']} autorNombre="Ana"/>,reporte:Reporte,resenas:Resenas,
    menu:()=><ReportMenuButton targetType="user" targetId="u1"/>,
    rankings:()=><RankingHeader categories={[]} periods={[{period:'2026-11',is_frozen:true}]} currentPeriod="2026-12"/>,
    suspender:()=><ReportRowActions reportId="r1" targetType="user" targetId="u1" isAdmin/>,
    rol:()=><RoleActions userId="u1" currentRoles={[]} cuenta="@ana"/>};
  const raiz=createRoot(document.getElementById('root'));
  window.regresos=0;window.rutas=[];window.history.back=()=>{window.regresos++};
  window.fetch=()=>new Promise(listo=>{window.responderReporte=()=>listo(new Response('{}',{status:201}))});
  window.montar=(cual)=>{const Pantalla=PANTALLAS[cual];flushSync(()=>raiz.render(<><CapacitorInit/><Pantalla/></>))};`;

let js: string;
let css: string;

test.beforeAll(async () => {
  // Empaquetar y compilar el CSS pasa de 30 s con la maquina cargada.
  test.setTimeout(120_000);
  const web = path.resolve(__dirname, "..");
  const salida = await esbuild.build({
    stdin: { contents: ENTRADA, resolveDir: web, loader: "tsx" },
    bundle: true,
    write: false,
    outdir: "salida",
    format: "iife",
    platform: "browser",
    jsx: "automatic",
    tsconfig: path.join(web, "tsconfig.json"),
    // Next pone la direccion del almacen al compilar; el cajon de resenas la lee.
    define: { "process.env.NODE_ENV": '"production"', "process.env.NEXT_PUBLIC_SUPABASE_URL": '"https://almacen.invalid"' },
    plugins: [
      {
        name: "fronteras",
        setup(build: Constructor) {
          const escapar = (texto: string) => texto.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          const filter = new RegExp(`^(${Object.keys(STUBS).map(escapar).join("|")})$`);
          build.onResolve({ filter }, (args) => ({ path: args.path, namespace: "stub" }));
          build.onLoad({ filter: /.*/, namespace: "stub" }, (args) => ({
            contents: STUBS[args.path],
            loader: "js",
            resolveDir: web,
          }));
        },
      },
    ],
  });
  js = salida.outputFiles.find((archivo) => archivo.path.endsWith(".js"))!.text;

  // El CSS de verdad, solo con las clases de la pantalla de campos y del cajon.
  const postcss = requireLocal(requireLocal.resolve("postcss", { paths: [requireLocal.resolve("@tailwindcss/postcss")] })) as (
    plugins: unknown[],
  ) => { process: (fuente: string, opciones: object) => Promise<{ css: string }> };
  const hoja = path.join(web, "app/globals.css");
  const fuente = readFileSync(hoja, "utf8").replace(
    '@import "tailwindcss";',
    `@import "tailwindcss" source(none);
@source inline("text-xs text-sm text-2xl");
@source "../components/product/product-reviews-drawer.tsx";
@source "../components/ui/dialog.tsx";
@source "../components/moderation";`,
  );
  css = (await postcss([(requireLocal("@tailwindcss/postcss") as () => unknown)()]).process(fuente, { from: hoja })).css;
});

/** Pinta la pantalla dentro de la app y espera a que el boton Atras este escuchando. */
async function abrirApp(page: Page, cual: string): Promise<void> {
  await page.route("**/*", (ruta) => ruta.abort());
  await page.setContent(
    '<html lang="es"><head><meta name="viewport" content="width=device-width, initial-scale=1"/></head><body><div id="root"></div></body></html>',
  );
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ content: js });
  await page.evaluate((nombre) => (window as unknown as Ventana).montar(nombre), cual);
  await page.waitForFunction(() => Boolean((window as unknown as Ventana).atrasNativo));
}

/** La persona toca el boton Atras del telefono, con paginas a las que volver. */
const atras = (page: Page) =>
  page.evaluate(() => (window as unknown as Ventana).atrasNativo!({ canGoBack: true }));

const regresos = (page: Page) => page.evaluate(() => (window as unknown as Ventana).regresos);

/** Con esto a la vista, la app de iPhone esconde su barra nativa. */
const TAPA_EN_IPHONE = /modal: !!document\.querySelector\('([^']+)'\)/.exec(
  readFileSync(path.resolve(__dirname, "../ios/App/App/CromoNativo.swift"), "utf8"),
)![1]!;

const VENTANAS: Array<{ pantalla: string; abrir: string; ventana?: string; rol?: "menu"; chica?: true }> = [
  { pantalla: "chat", abrir: "Ver la foto completa", ventana: "Foto ampliada" },
  { pantalla: "comunidad", abrir: "Ver Imagen 1 de 2 publicada por Ana", ventana: "Imagen ampliada" },
  { pantalla: "reporte", abrir: "Reportar", ventana: "Reportar usuario" },
  { pantalla: "menu", abrir: "Más opciones", rol: "menu", chica: true },
  { pantalla: "rankings", abrir: "Diciembre de 2026", chica: true },
  { pantalla: "suspender", abrir: "Suspender autor", ventana: "Confirmar acción de seguridad" },
  { pantalla: "rol", abrir: "Hacer Admin", ventana: "Confirmar acción de seguridad" },
];

for (const { pantalla, abrir, ventana, rol = "dialog", chica = false } of VENTANAS) {
  test(`Atras cierra lo que abre «${abrir}» y se queda en la pantalla (${pantalla})`, async ({ page }) => {
    await abrirApp(page, pantalla);
    await page.getByRole("button", { name: abrir }).first().click();
    const dialogo = page.getByRole(rol, { name: ventana });
    await expect(dialogo).toBeVisible();
    expect((await page.locator(TAPA_EN_IPHONE).count()) > 0).toBe(!chica);

    await atras(page);
    await expect(dialogo).toHaveCount(0);
    expect(await regresos(page)).toBe(0);

    // Ya cerrada, Atras vuelve a ser Atras.
    await atras(page);
    expect(await regresos(page)).toBe(1);
  });
}

test("Atras no cierra el reporte mientras se envia, ni saca de la pantalla", async ({ page }) => {
  await abrirApp(page, "reporte");
  await page.getByRole("button", { name: "Reportar" }).click();
  await page.getByRole("radio").first().check();
  await page.getByRole("button", { name: "Enviar reporte" }).click();

  await atras(page);
  const dialogo = page.getByRole("dialog", { name: "Reportar usuario" });
  await expect(dialogo).toBeVisible();
  expect(await regresos(page)).toBe(0);

  await page.evaluate(() => (window as unknown as Ventana).responderReporte());
  await expect(dialogo).toHaveCount(0);
});

/** El cajon de resenas, con el menu de una resena abierto encima. */
async function abrirMenuDeResena(page: Page) {
  await abrirApp(page, "resenas");
  await page.getByRole("button", { name: "Ver reseñas" }).click();
  await page.getByRole("button", { name: "Reportar reseña" }).click();
  await expect(page.getByRole("menu")).toBeVisible();
  return page.getByRole("dialog", { name: "Tienda verde" });
}

/** El cajon de resenas, con un reporte a medio escribir encima. */
async function empezarReporteDeResena(page: Page) {
  const cajon = await abrirMenuDeResena(page);
  await page.getByRole("menuitem", { name: "Reportar reseña" }).click();
  const reporte = page.getByRole("dialog", { name: "Reportar reseña" });
  await reporte.getByRole("radio").first().check();
  await reporte.getByRole("textbox").fill("Me insultó");
  return { cajon, reporte };
}

const TAMANOS = [
  { tamano: "telefono", uso: {} },
  { tamano: "escritorio", uso: { isMobile: false, hasTouch: false, viewport: { width: 1280, height: 800 } } },
];

/** Atras manda un Escape propio, que no se puede cancelar; el del teclado si. */
const CIERRES = [
  { como: "Atras", cerrar: atras },
  { como: "la tecla Escape", cerrar: (page: Page) => page.keyboard.press("Escape") },
];

for (const { tamano, uso } of TAMANOS) {
  test.describe(`cajon de resenas, ${tamano}`, () => {
    test.use(uso);

    for (const { como, cerrar } of CIERRES) {
      test(`${como} cierra el menu, luego el cajon`, async ({ page }) => {
        const cajon = await abrirMenuDeResena(page);
        await cerrar(page);
        await expect(page.getByRole("menu")).toHaveCount(0);
        await expect(cajon).toBeVisible();

        await cerrar(page);
        await expect(cajon).toHaveCount(0);
        expect(await regresos(page)).toBe(0);
      });

      test(`${como} cierra el reporte, luego el cajon`, async ({ page }) => {
        const { cajon, reporte } = await empezarReporteDeResena(page);
        await cerrar(page);
        await expect(reporte).toHaveCount(0);
        await expect(cajon).toBeVisible();

        await cerrar(page);
        await expect(cajon).toHaveCount(0);
        expect(await regresos(page)).toBe(0);
      });

      test(`${como} no tira el reporte mientras se envia`, async ({ page }) => {
        const { reporte } = await empezarReporteDeResena(page);
        await reporte.getByRole("button", { name: "Enviar reporte" }).click();
        await cerrar(page);
        await expect(reporte.getByRole("textbox")).toHaveValue("Me insultó");
      });
    }

    test("un toque fuera del cajon no tira el reporte a medias", async ({ page }) => {
      const { cajon, reporte } = await empezarReporteDeResena(page);
      const caja = (await cajon.boundingBox())!;
      expect(caja.x).toBeGreaterThan(20);
      await (uso.hasTouch === false ? page.mouse.click(8, 400) : page.touchscreen.tap(8, 400));
      await page.waitForTimeout(300);
      await expect(reporte.getByRole("textbox")).toHaveValue("Me insultó");
    });
  });
}

/** Lo que hace un pellizco con dos dedos: ampliar la pagina. */
async function ampliar(page: Page, escala: number): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: escala });
  await cdp.detach();
  await expect.poll(() => page.evaluate(() => window.visualViewport!.scale)).toBe(escala);
}

/** Arrastra un dedo de un punto a otro de la pantalla; `sinSoltar` mira lo que se ve antes de levantarlo. */
async function arrastrar(page: Page, [x1, y1]: [number, number], [x2, y2]: [number, number], sinSoltar?: () => Promise<void>): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: x1, y: y1 }] });
  for (let i = 1; i <= 8; i++) {
    const punto = { x: x1 + ((x2 - x1) * i) / 8, y: y1 + ((y2 - y1) * i) / 8 };
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [punto] });
  }
  await sinSoltar?.();
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}

const rutas = (page: Page) => page.evaluate(() => (window as unknown as Ventana).rutas);

// Las coordenadas caben en la pantalla tambien ampliada al doble (187 x 406).
const GESTOS: Array<{ gesto: string; desde: [number, number]; hasta: [number, number]; pide: string }> = [
  { gesto: "a un lado", desde: [160, 200], hasta: [40, 200], pide: "/buscar" },
  { gesto: "hacia abajo", desde: [90, 40], hasta: [90, 380], pide: "recargar" },
];

for (const { gesto, desde, hasta, pide } of GESTOS) {
  test(`arrastrar ${gesto} pide «${pide}», pero no con la pagina ampliada`, async ({ page }) => {
    await abrirApp(page, "pestanas");
    await arrastrar(page, desde, hasta);
    await expect.poll(() => rutas(page)).toEqual([pide]);

    await ampliar(page, 2);
    await arrastrar(page, desde, hasta);
    // La ruta se pide un instante despues de soltar: sin esperar, esto pasaria siempre.
    await page.waitForTimeout(500);
    expect(await rutas(page)).toEqual([pide]);
  });
}

test("ampliar el registro no encoge su pantalla", async ({ page }) => {
  await abrirApp(page, "alta");
  const pantalla = page.getByText("Paso 1").locator("..");
  await expect(pantalla).toHaveCSS("height", "812px");
  await ampliar(page, 2);
  await page.waitForTimeout(200);
  await expect(pantalla).toHaveCSS("height", "812px");
});

const CAMPOS = ["xs", "sm", "lista", "texto", "heredado", "codigo"];
const letras = (page: Page) =>
  page.evaluate((nombres) => nombres.map((n) => getComputedStyle(document.querySelector(`[aria-label="${n}"]`)!).fontSize), CAMPOS);

test("en el telefono ningun campo baja de 16 px, y los grandes se quedan como estan", async ({ page }) => {
  await abrirApp(page, "campos");
  expect(await letras(page)).toEqual(["16px", "16px", "16px", "16px", "16px", "24px"]);
});

test.describe("con raton", () => {
  test.use({ isMobile: false, hasTouch: false, viewport: { width: 1280, height: 800 } });

  test("los campos conservan su tamano", async ({ page }) => {
    await abrirApp(page, "campos");
    expect(await letras(page)).toEqual(["12px", "14px", "14px", "14px", "14px", "24px"]);
  });
});

/**
 * Android dibuja la app de orilla a orilla: la hora queda encima de lo de arriba y la barra de gestos encima de lo de
 * abajo, y ahi un boton no se puede tocar. La pagina lo sabe por env(safe-area-inset-*), que Chrome simula.
 */
const BARRAS = { arriba: 48, abajo: 24 };

const EN_LA_ORILLA = `
  import {useEffect,useState} from 'react';import {createRoot} from 'react-dom/client';
  import SellerLayout from './app/seller/layout';
  import {VerificationUpload} from './app/seller/verificacion/verification-upload';
  import {EliminarComunidad} from './components/comunidades/admin/eliminar-comunidad';
  import {MiembrosSeccion} from './components/comunidades/admin/miembros-seccion';
  import {usePadron} from './components/comunidades/admin/use-padron';
  import {ComunidadMiembrosDrawer} from './components/comunidades/comunidad-miembros-drawer';
  import {ConfirmarDialog} from './components/comunidades/confirmar-dialog';
  import {FundarDrawer} from './components/comunidades/fundar-drawer';
  import {JoinButton} from './components/comunidades/join-button';
  import {AdminShell} from './components/layout/admin-shell';
  import {PullToRefreshWrapper} from './components/layout/pull-to-refresh-wrapper';
  import {SellerMobileDrawer} from './components/layout/seller-mobile-drawer';
  import {Sidebar} from './components/layout/sidebar';
  import {AppointmentScheduler} from './components/product/appointment-scheduler';
  import {GalleryTopBar} from './components/product/gallery-top-bar';
  import {ProductMediaCropper} from './components/product/product-media-cropper';
  import {ProductReviewsDrawer} from './components/product/product-reviews-drawer';
  import {AvatarCropperModal} from './components/profile/avatar-cropper-modal';
  import {PaymentMethodsModal} from './components/profile/payment-methods-modal';
  import {TrustLevelsModal} from './components/profile/trust-levels-modal';
  import {CreateRequestDrawer} from './components/solicitudes/create-request-drawer';
  const nada=()=>{};
  const FOTO='data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="900" height="1200"/>';
  const ANA={user_id:'ana',nombre:'Ana',foto:null,rol:'member',joined_at:'2026-10-22',trust_level:null};
  const Miembros=({nombre='Ana'})=><MiembrosSeccion communityId="c1" miRol="owner" miUserId="yo" padron={usePadron('c1',{items:[{...ANA,nombre}],cursor:null})}/>;
  const PanelDeTienda=()=>{const [arbol,setArbol]=useState(null);useEffect(()=>{SellerLayout({children:null}).then(setArbol)},[]);return arbol};
  const CORTE={id:'corte',titulo:'Corte',creador_id:'eva',appointment_start_time:'09:00:00',appointment_end_time:'13:00:00',appointment_duration_minutes:60};
  const PANTALLAS={
    integrantes:<ComunidadMiembrosDrawer communityId="c1" nombre="Vecinas" miembrosCount={1} solicitudes={null} onClose={nada}/>,
    fundar:<FundarDrawer userId="ana" onClose={nada} lat={19} lng={-98} cuotaInicial={{puede_fundar:true,fundadas_vivas:0,tope_vivas:3}}/>,
    solicitud:<CreateRequestDrawer onClose={nada} onCreated={nada}/>,
    resenas:<ProductReviewsDrawer open onClose={nada} reviews={[]} averageRating={4} reviewsCount={9} sellerName="Tienda verde"/>,
    cita:<AppointmentScheduler open onClose={nada} product={CORTE}/>,
    tienda:<SellerMobileDrawer storeName="Tienda verde" vendedorId="ana"/>,
    niveles:<TrustLevelsModal open onOpenChange={nada} confianza={{verificada:true,nivel:'confiable'}} trustPoints={120}/>,
    eliminar:<EliminarComunidad communityId="c1" nombre="Vecinas"/>,
    salir:<ConfirmarDialog open onOpenChange={nada} titulo="Salir y archivar Vecinas" confirmar="Salir y archivar" peligroso onConfirmar={nada}
      cuerpo="Eres la única persona en esta comunidad. Si sales, se archiva: dejará de verse, nadie podrá leerla ni unirse."/>,
    sacar:<Miembros/>,
    sacarLargo:<Miembros nombre={'abcdefghij'.repeat(10)}/>,
    pagos:<PaymentMethodsModal open onOpenChange={nada} metodosPagoAceptados="Efectivo, Tarjeta de crédito, Transferencia bancaria, OXXO Pay" displayName="Tienda verde"/>,
    verificacion:<VerificationUpload userId="ana" avisoVersion="1.0" yaConsintio verification={null}
      sellerVerification={{id:'v1',status:'pending',ine_front_url:'a',ine_back_url:'b',selfie_url:'c',document_type:'INE'}}/>,
    recortar:<ProductMediaCropper open mediaSrc={FOTO} mediaType="image" onCancel={nada} onCropComplete={nada}/>,
    recortarVideo:<ProductMediaCropper open mediaSrc={FOTO} mediaType="video" onCancel={nada} onCropComplete={nada}/>,
    recortarPerfil:<AvatarCropperModal open imageSrc={FOTO} onCancel={nada} onSave={nada}/>,
    unirse:<JoinButton communityId="c1" nombre="Vecinas" esPrivada estado={{soy_miembro:false,mi_rol:null,solicitud_pendiente:false,miembros_count:9}}/>,
    lateral:<Sidebar user={{id:'ana'}} profile={{nombre:'Ana',foto:null,es_vendedor:true}} isAdmin/>,
    panel:<AdminShell esAdmin>{null}</AdminShell>,
    vendedor:<PanelDeTienda/>,
    ficha:<div className="relative"><GalleryTopBar productId="p1" productTitle="Playera" isFavorite={false} isOwner={false} estatus="disponible" tipo="producto"/></div>,
    recargar:<PullToRefreshWrapper><div style={{height:2000}}>Inicio</div></PullToRefreshWrapper>};
  window.montar=(cual)=>createRoot(document.getElementById('root')).render(PANTALLAS[cual]);`;

/** Las ventanas solo se abren: vale cualquier accion del servidor, y ningun mapa. */
const ACCION = STUBS["./actions"]!;
const MAPA = "export default ()=>null;";
const SIN_SERVIDOR: Record<string, string> = {
  "@/lib/observability/reportar": "export const reportarError=()=>{};",
  "@/lib/supabase/client": "export const createClient=()=>({auth:{getUser:async()=>({data:{user:{id:'ana'}}})}});",
  "@/lib/supabase/server": `const perfil=new Proxy({},{get:(_,que)=>que==='single'?async()=>({data:{nombre:'Ana',es_vendedor:true}}):()=>perfil});
    export const createClient=async()=>({auth:{getUser:async()=>({data:{user:{id:'ana'}}})},from:()=>perfil,rpc:async()=>({data:[]})});`,
  "@/lib/comunidades/leer-padron": "export const leerPaginaPadron=async()=>({data:{items:[],cursor:null}});",
  "@/lib/comunidades/group-photo": ACCION,
  "@/app/(marketplace)/comunidades/actions": ACCION,
  "@/app/(marketplace)/reviews/actions": ACCION,
  "@/app/(marketplace)/chat/actions": ACCION,
  "@/app/actions/purchase-request": ACCION,
  "@/app/actions/consentimiento": ACCION,
  "@/app/actions/verify-document": ACCION,
  "@/app/(marketplace)/comunidades/acciones-miembros": ACCION,
  "@/app/(marketplace)/favoritos/actions": ACCION,
  "@/app/(marketplace)/vender/actions": ACCION,
  "@/components/cuentas/hoja-cuentas": "export const HojaCuentas=()=>null;",
  "@/components/legal/cambio-legal-en-pantalla": "export const CambioLegalEnPantalla=()=>null;",
  "@/components/shared/publication-options-sheet": "export const PublicationOptionsSheet=({trigger})=>trigger;",
  "@/components/map/location-picker": MAPA,
  "@/components/map/delivery-map": MAPA,
};

/** Los controles que reciben un toque en alguna de las dos franjas: arriba al abrir, y abajo con todo recorrido. */
const debajoDeLasBarras = (page: Page) =>
  page.evaluate(({ arriba, abajo }) => {
    const debajo = new Set<string>();
    const mirar = (desde: number, hasta: number) => {
      for (let y = desde; y < hasta; y++)
        for (let x = 4; x < innerWidth; x += 4) {
          const control = document.elementFromPoint(x, y)?.closest("a, button, input, select, textarea");
          if (control) debajo.add(control.getAttribute("aria-label") ?? control.textContent ?? "");
        }
    };
    mirar(0, arriba);
    for (const caja of document.querySelectorAll("*")) caja.scrollTop = caja.scrollHeight;
    mirar(innerHeight - abajo, innerHeight);
    return [...debajo];
  }, BARRAS);

test.describe("ventanas que llegan a la orilla", () => {
  let pagina: PaginaAislada;
  // De pantalla baja: en uno mas alto, el menu de la tienda no llega a la orilla de abajo.
  test.use({ viewport: { width: 375, height: 667 } });

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    pagina = await prepararPaginaAislada(EN_LA_ORILLA, SIN_SERVIDOR);
  });

  async function abrirConBarras(page: Page, pantalla: string): Promise<void> {
    const { arriba, abajo } = BARRAS;
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: arriba, topMax: arriba, bottom: abajo, bottomMax: abajo } });
    await abrirPaginaAislada(page, pagina);
    // Con viewport-fit=cover, como app/layout.tsx, y sin animaciones: la ventana sale ya en su sitio.
    await page.locator("meta[name=viewport]").evaluate((meta) => meta.setAttribute("content", "width=device-width, initial-scale=1, viewport-fit=cover"));
    await page.addStyleTag({ content: "* { animation: none !important; transition: none !important }" });
    await page.evaluate((cual) => (window as unknown as Ventana).montar(cual), pantalla);
  }

  for (const { pantalla, abrir, control = "Cerrar", alto } of [
    { pantalla: "integrantes" },
    { pantalla: "fundar" },
    { pantalla: "solicitud" },
    { pantalla: "resenas", control: "Cerrar reseñas" },
    { pantalla: "cita", control: "Confirmar y Agendar" },
    { pantalla: "tienda", abrir: "Abrir menú de tienda", control: "Cerrar menú" },
    { pantalla: "niveles" },
    { pantalla: "eliminar", abrir: "Eliminar comunidad", alto: 512 }, // lo que deja el teclado
    { pantalla: "recortar", control: "Recortar y usar" },
    { pantalla: "recortarVideo", control: "Recortar y usar" },
    { pantalla: "recortarPerfil", control: "Guardar foto" },
  ]) {
    test(`las barras de Android no tapan ningun control (${pantalla})`, async ({ page }) => {
      if (alto) await page.setViewportSize({ width: 375, height: alto });
      await abrirConBarras(page, pantalla);
      if (abrir) await page.getByRole("button", { name: abrir }).click();
      await expect(page.getByRole("button", { name: control, exact: true })).toBeInViewport({ ratio: 1 });
      expect(await debajoDeLasBarras(page)).toEqual([]);
    });
  }

  test("a la foto de una solicitud se llega con Tab: dice para que es y pinta su contorno", async ({ page }) => {
    await abrirConBarras(page, "solicitud");
    await page.getByRole("button", { name: "1 semana" }).focus();
    await page.keyboard.press("Tab");
    const foto = page.getByLabel("Agregar foto de referencia");
    await expect(foto).toBeFocused();
    await expect(foto.locator("..")).toHaveCSS("outline-style", "solid");
  });

  test("con teclado, el foco sigue a la foto de una solicitud: a quitarla al elegirla, y al campo al quitarla", async ({ page }) => {
    await abrirConBarras(page, "solicitud");
    const campo = page.getByLabel("Agregar foto de referencia");
    // Se espera el selector desde antes de enfocar: pedido junto con la tecla, en una maquina lenta la tecla llega primero.
    const abierto = page.waitForEvent("filechooser");
    await campo.focus();
    await page.keyboard.press("Enter");
    const selector = await abierto;
    await selector.setFiles({ name: "silla.png", mimeType: "image/png", buffer: Buffer.from("foto") });
    await expect(page.getByRole("button", { name: "Quitar foto" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(campo).toBeFocused();
  });

  test("a la galeria y la camara de la verificacion se llega con Tab, y un toque abre el selector una sola vez", async ({ page }) => {
    await abrirConBarras(page, "verificacion");
    await page.getByRole("button", { name: "Eliminar" }).first().focus();
    for (const nombre of ["Galería: Selfie", "Cámara: Selfie"]) {
      await page.keyboard.press("Tab");
      const campo = page.getByLabel(nombre);
      await expect(campo).toBeFocused();
      await expect(campo.locator("..")).toHaveCSS("outline-style", "solid");
    }

    // Cada clic que le llega al campo es un selector; Chrome avisa una sola vez aunque sean dos.
    const galeria = page.getByLabel("Galería: Selfie");
    const clics = await galeria.evaluateHandle((campo) => {
      const recibidos: Event[] = [];
      campo.addEventListener("click", (clic) => recibidos.push(clic));
      return recibidos;
    });
    await Promise.all([page.waitForEvent("filechooser"), galeria.locator("..").tap()]);
    expect(await clics.evaluate((recibidos) => recibidos.length)).toBe(1);
    await expect(galeria.locator("..")).toHaveCSS("outline-style", "none");
  });

  // El telefono deja agrandar la letra, y con ella crece la ventana: lo que no cabe se alcanza desplazandola.
  for (const { pantalla, abrir, botones } of [
    { pantalla: "salir", botones: ["Cerrar", "Salir y archivar", "Cancelar"] },
    { pantalla: "sacar", abrir: "Sacar", botones: ["Cerrar", "Sacar", "Cancelar"] },
    { pantalla: "verificacion", abrir: "Credencial Universitaria", botones: ["Sí, eliminar y cambiar", "Cancelar"] },
    { pantalla: "pagos", botones: ["Cerrar"] },
    { pantalla: "recortar", botones: ["Restablecer", "Cancelar", "Recortar y usar"] },
    { pantalla: "recortarPerfil", botones: ["Restablecer", "Cancelar", "Guardar foto"] },
  ]) {
    test(`con la letra al doble se llega a todos los botones (${pantalla})`, async ({ page }) => {
      await abrirConBarras(page, pantalla);
      if (abrir) await page.getByRole("button", { name: abrir }).click();
      const ventana = page.getByRole("dialog");
      await expect(ventana).toBeVisible();
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "200%";
      });
      // scrollIntoViewIfNeeded mueve tambien una ventana que el dedo no puede mover. En los recortadores es la tarjeta del dialogo.
      const tarjeta = pantalla.startsWith("recortar") ? ventana.locator(":scope > div") : ventana;
      await expect(tarjeta, "la ventana se deja desplazar").toHaveCSS("overflow-y", "auto");
      for (const nombre of botones) {
        const boton = ventana.getByRole("button", { name: nombre, exact: true });
        await boton.scrollIntoViewIfNeeded();
        const caja = (await boton.boundingBox())!;
        expect(caja.y, `${nombre}, debajo de la hora`).toBeGreaterThanOrEqual(BARRAS.arriba);
        expect(caja.y + caja.height, `${nombre}, encima de la barra de gestos`).toBeLessThanOrEqual(667 - BARRAS.abajo);
      }
    });
  }

  test("con la letra al doble, al cambiar de documento se ve primero la pregunta", async ({ page }) => {
    await abrirConBarras(page, "verificacion");
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    await page.getByRole("button", { name: "Credencial Universitaria" }).click();
    await expect(page.getByRole("dialog").getByRole("heading")).toBeInViewport({ ratio: 1 });
  });

  // La ventana recorta lo que se sale de ella, y el nombre admite 100 letras.
  test("en una computadora, un nombre largo y sin espacios no deja «Sacar» fuera de su ventana", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await abrirConBarras(page, "sacarLargo");
    await page.getByRole("button", { name: "Sacar" }).click();
    const ventana = page.getByRole("dialog");
    await expect(ventana.getByRole("button", { name: "Sacar", exact: true })).toBeInViewport({ ratio: 1 });
    expect(await ventana.evaluate((caja) => caja.scrollWidth - caja.clientWidth), "el nombre tampoco se sale").toBe(0);
  });

  test("el titulo de «Solicitar unirse» termina antes de la X, por largo que sea el nombre", async ({ page }) => {
    await abrirConBarras(page, "unirse");
    await page.getByRole("button", { name: "Solicitar unirse" }).click();
    const ventana = page.getByRole("dialog");
    const termina = await ventana.getByRole("heading").evaluate((titulo) => titulo.getBoundingClientRect().right - parseFloat(getComputedStyle(titulo).paddingRight));
    expect(termina).toBeLessThanOrEqual((await ventana.getByRole("button", { name: "Cerrar" }).boundingBox())!.x);
  });

  // Desde 768 px de ancho no esta la cabecera del telefono, que es la que deja el lugar de la hora.
  for (const pantalla of ["lateral", "panel", "vendedor"]) {
    test(`en una tableta las barras no tapan ningun control (${pantalla})`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await abrirConBarras(page, pantalla);
      await expect(page.getByRole("link").first()).toBeVisible();
      expect(await debajoDeLasBarras(page)).toEqual([]);
    });
  }

  test("los botones sobre la foto de la ficha no suman la hora: su franja ya cuelga de la cabecera", async ({ page }) => {
    await abrirConBarras(page, "ficha");
    expect((await page.getByRole("button", { name: "Volver" }).boundingBox())!.y).toBe(12);
  });

  test("la rueda de actualizar sale debajo de la hora", async ({ page }) => {
    await abrirConBarras(page, "recargar");
    const rueda = page.locator("div[aria-hidden=true]");
    // Lo justo para que al soltar se actualice.
    await arrastrar(page, [180, 300], [180, 500], async () => {
      await expect(rueda).toHaveCSS("opacity", "1");
      expect((await rueda.boundingBox())!.y).toBeGreaterThanOrEqual(BARRAS.arriba);
    });
  });
});
