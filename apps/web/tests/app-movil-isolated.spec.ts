/**
 * La web en el telefono, sin servidor: el boton Atras de Android y el zoom.
 *
 * Se monta el CapacitorInit REAL con el puente nativo sustituido. El doble de
 * @capacitor/app guarda el oyente de "backButton", y `atras()` lo llama igual
 * que lo hace la app cuando la persona toca Atras.
 */
import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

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
  "next/navigation": `const router={prefetch:()=>{},push:(ruta)=>window.rutas.push(ruta),refresh:()=>window.rutas.push('recargar')};
    export const useRouter=()=>router;export const usePathname=()=>'/';`,
  "next/link": "import React from 'react';export default function Link({prefetch,...p}){return React.createElement('a',p)}",
  "next/image": "import React from 'react';export default function Image({fill,priority,...p}){return React.createElement('img',p)}",
};

const ENTRADA = `
  import React,{useState} from 'react';import {createRoot} from 'react-dom/client';import {flushSync} from 'react-dom';
  import {CapacitorInit} from './components/capacitor-init';
  import {MessagePhotos} from './app/(marketplace)/chat/[id]/message-photos';
  import {ImagenesPublicacion} from './components/comunidades/post-card';
  import {ReportModal} from './components/moderation/report-modal';
  import {PageSwipeWrapper} from './components/layout/page-swipe-wrapper';
  import {PullToRefreshWrapper} from './components/layout/pull-to-refresh-wrapper';
  import {OnboardingViewport} from './components/onboarding/onboarding-shell';
  const FOTOS=[{type:'image',path:'uno.jpg',w:800,h:600},{type:'image',path:'dos.jpg',w:800,h:600}];
  const FIRMAS=new Map(FOTOS.map(f=>[f.path,'https://fotos.invalid/'+f.path]));
  function Reporte(){const [abierto,setAbierto]=useState(false);
    return <><button onClick={()=>setAbierto(true)}>Reportar</button>
      <ReportModal open={abierto} onClose={()=>setAbierto(false)} targetType="user" targetId="u1" targetLabel="@ana"/></>;}
  const Pestanas=()=><PullToRefreshWrapper><PageSwipeWrapper isVendedor={false}><div style={{height:2000}}>Inicio</div></PageSwipeWrapper></PullToRefreshWrapper>;
  const Campos=()=><><input aria-label="xs" className="text-xs"/><input aria-label="sm" className="text-sm"/>
    <select aria-label="lista" className="text-sm"/><textarea aria-label="texto" className="text-sm"/>
    <label className="text-sm"><input aria-label="heredado"/></label><input aria-label="codigo" className="text-2xl"/></>;
  const PANTALLAS={pestanas:Pestanas,campos:Campos,
    alta:()=><OnboardingViewport><p>Paso 1</p></OnboardingViewport>,
    chat:()=><MessagePhotos adjuntos={FOTOS} firmas={FIRMAS} esPropio={false}/>,
    comunidad:()=><ImagenesPublicacion rutas={['uno.jpg','dos.jpg']} autorNombre="Ana"/>,reporte:Reporte};
  const raiz=createRoot(document.getElementById('root'));
  window.regresos=0;window.rutas=[];window.history.back=()=>{window.regresos++};
  window.fetch=()=>new Promise(listo=>{window.responderReporte=()=>listo(new Response('{}',{status:201}))});
  window.montar=(cual)=>{const Pantalla=PANTALLAS[cual];flushSync(()=>raiz.render(<><CapacitorInit/><Pantalla/></>))};`;

let js: string;
let css: string;

test.beforeAll(async () => {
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
    define: { "process.env.NODE_ENV": '"production"' },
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

  // El CSS de verdad, solo con las clases que usa la pantalla de campos.
  const postcss = requireLocal(requireLocal.resolve("postcss", { paths: [requireLocal.resolve("@tailwindcss/postcss")] })) as (
    plugins: unknown[],
  ) => { process: (fuente: string, opciones: object) => Promise<{ css: string }> };
  const hoja = path.join(web, "app/globals.css");
  const fuente = readFileSync(hoja, "utf8").replace(
    '@import "tailwindcss";',
    '@import "tailwindcss" source(none);\n@source inline("text-xs text-sm text-2xl");',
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

const VENTANAS = [
  { pantalla: "chat", abrir: "Ver la foto completa", ventana: "Foto ampliada" },
  { pantalla: "comunidad", abrir: "Ver Imagen 1 de 2 publicada por Ana", ventana: "Imagen ampliada" },
  { pantalla: "reporte", abrir: "Reportar", ventana: "Reportar usuario" },
];

for (const { pantalla, abrir, ventana } of VENTANAS) {
  test(`Atras cierra «${ventana}» y se queda en la pantalla (${pantalla})`, async ({ page }) => {
    await abrirApp(page, pantalla);
    await page.getByRole("button", { name: abrir }).first().click();
    const dialogo = page.getByRole("dialog", { name: ventana });
    await expect(dialogo).toBeVisible();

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

/** Lo que hace un pellizco con dos dedos: ampliar la pagina. */
async function ampliar(page: Page, escala: number): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: escala });
  await cdp.detach();
  await expect.poll(() => page.evaluate(() => window.visualViewport!.scale)).toBe(escala);
}

/** Arrastra un dedo de un punto a otro de la pantalla. */
async function arrastrar(page: Page, [x1, y1]: [number, number], [x2, y2]: [number, number]): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: x1, y: y1 }] });
  for (let i = 1; i <= 8; i++) {
    const punto = { x: x1 + ((x2 - x1) * i) / 8, y: y1 + ((y2 - y1) * i) / 8 };
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [punto] });
  }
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
