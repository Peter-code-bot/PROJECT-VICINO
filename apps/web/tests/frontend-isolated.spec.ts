import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
const localRequire = createRequire(path.resolve(__dirname, "../package.json"));
const esbuild = localRequire(localRequire.resolve("esbuild", { paths: [localRequire.resolve("tsx")] })) as { build: (options: object) => Promise<{ outputFiles: Array<{ text: string }> }> };
/** Sentry no cabe en esta pagina: lo que la pantalla de error reporta queda anotado en window.reportes. */
const reportesALaVista = {
  name: "reportes-a-la-vista",
  setup(build: { onResolve: (o: object, f: () => object) => void; onLoad: (o: object, f: () => object) => void }) {
    build.onResolve({ filter: /^@\/lib\/observability\/reportar$/ }, () => ({ path: "reportar", namespace: "anotado" }));
    build.onLoad({ filter: /.*/, namespace: "anotado" }, () => ({
      contents: "export const reportarError=(error,contexto)=>{(window.reportes??=[]).push([error.message,contexto.tags.action]);};",
    }));
  },
};
let js: string;
let css: string;

test.beforeAll(async () => {
  const web = path.resolve(__dirname, "..");
  const result = await esbuild.build({
    stdin: { contents: `import React from 'react'; import {createRoot} from 'react-dom/client'; import {flushSync} from 'react-dom';
      import {SkeletonLista} from './components/shared/loading-skeletons';
      import ErrorDePagina from './app/error';
      const root=createRoot(document.getElementById('root'));
      // La carga rapida trae su contenido a los 100 ms. La lenta, un rato despues de que el esqueleto se vio:
      // con un plazo fijo, si el navegador se detiene, el contenido llegaria antes y no se probaria nada.
      window.loading=(lenta)=>new Promise(resolve=>requestAnimationFrame((start)=>{
        flushSync(()=>root.render(React.createElement(SkeletonLista,{n:3})));
        const frames=[];
        let llega;
        const contenidoEn=(ms)=>{clearTimeout(llega);llega=setTimeout(()=>flushSync(()=>root.render(React.createElement('p',null,'Contenido sintetico'))),ms);};
        function frame(now){ const node=document.querySelector('.esqueleto-demorado');
          if(!node) {resolve(frames);return;}
          const style=getComputedStyle(node), visible=style.opacity==='1';
          if(lenta&&visible&&!frames.some(f=>f.visible)) contenidoEn(300);
          frames.push({ms:now-start,visible,duration:style.animationDuration,tapa:node.getAnimations()[0]?.effect.getComputedTiming().endTime??null});requestAnimationFrame(frame);}
        requestAnimationFrame(frame);
        contenidoEn(lenta?5000:100);
      }));
      window.errorPage=()=>flushSync(()=>root.render(React.createElement(ErrorDePagina,{error:new Error('synthetic'),reset:()=>{},retry:()=>{window.retried=true}})));
      window.skeleton=()=>flushSync(()=>root.render(React.createElement(SkeletonLista,{n:3})));`, resolveDir: web, loader: "tsx" },
    bundle: true, write: false, format: "iife", platform: "browser", jsx: "automatic",
    tsconfig: path.join(web, "tsconfig.json"), define: { "process.env.NODE_ENV": '"production"' },
    plugins: [reportesALaVista],
  });
  js = result.outputFiles[0].text;
  // Usar CSS real; Tailwind se compila con los plugins ya instalados.
  const postcss = localRequire(localRequire.resolve("postcss", { paths: [localRequire.resolve("@tailwindcss/postcss")] })) as (plugins: unknown[]) => { process: (source: string, options: object) => Promise<{ css: string }> };
  const tailwind = localRequire("@tailwindcss/postcss") as () => unknown;
  css = (await postcss([tailwind()]).process(readFileSync(path.join(web, "app/globals.css"), "utf8"), { from: path.join(web, "app/globals.css") })).css;
});

test.beforeEach(async ({ page }) => {
  await page.route("**/*", (route) => route.abort());
  await page.setContent('<html lang="es"><body><button id="focus">Foco conservado</button><div id="root"></div></body></html>');
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ content: js });
});

for (const theme of ["light", "dark"]) test(`esqueleto: 20 montajes rapidos/lentos, ${theme}`, async ({ page }, info) => {
  test.setTimeout(35_000);
  await page.evaluate((dark) => document.documentElement.classList.toggle("dark", dark), theme === "dark");
  const timings: number[] = [];
  for (let n = 0; n < 20; n++) {
    const lenta = n % 2 === 1;
    const frames = await page.evaluate((si) => (window as unknown as { loading: (lenta: boolean) => Promise<Array<{ms: number; visible: boolean; duration: string; tapa: number | null}>> }).loading(si), lenta);
    // Cuadro por cuadro y no con un reloj aparte: con el navegador cargado, el contenido de la rapida puede
    // tardar mas de 180 ms, y entonces el esqueleto si se ve. Lo que no cambia: nunca antes de 180 ms, y se
    // ve en cuanto deja de correr la animacion que lo tapa, que dura eso y empieza sin espera.
    for (const { ms, visible, tapa } of frames) {
      if (ms < 180) expect(visible, `a los ${ms} ms`).toBe(false);
      expect(tapa, `a los ${ms} ms, ${visible ? "visible" : "tapado"}`).toBe(visible ? null : 180);
    }
    const first = frames.find((frame) => frame.visible);
    if (lenta) {
      expect(first).toBeDefined();
      expect(first!.duration).toBe("0.18s");
      timings.push(first!.ms);
    }
  }
  await info.attach("timings", { body: JSON.stringify(timings), contentType: "application/json" });
});

test('DOM accesible, reduced motion y animaciones desactivadas; reintento funcional', async ({ page }, info) => {
  await page.locator('#focus').focus();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => (window as unknown as { skeleton: () => void }).skeleton());
  const status = page.getByRole('status');
  await expect(status).toHaveText('Cargando');
  expect(await status.evaluate((node) => Boolean(node.closest('[aria-busy="true"], [aria-hidden="true"]')))).toBe(false);
  await expect(page.locator('.esqueleto-demorado')).toHaveCSS('opacity', '1');
  await expect(page.locator('.skeleton').first()).toHaveCSS('animation-name', 'none');
  await expect(page.locator('#focus')).toBeFocused();
  await page.screenshot({ path: info.outputPath('reduced-motion.png') });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.addStyleTag({ content: '.esqueleto-demorado {animation:none !important}' });
  await expect(page.locator('.esqueleto-demorado')).toHaveCSS('opacity', '1');
  await page.evaluate(() => (window as unknown as { errorPage: () => void }).errorPage());
  await page.getByRole('button', { name: 'Reintentar' }).click();
  expect(await page.evaluate(() => (window as unknown as { retried: boolean }).retried)).toBe(true);
  expect(await page.evaluate(() => (window as unknown as { reportes: string[][] }).reportes)).toEqual([['synthetic', 'pantallaDeError']]);
});
