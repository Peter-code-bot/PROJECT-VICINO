/** Browser fixture for publication cards and options. No remote requests. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { abrir, motores } from "./lib/navegador.mjs";

const web = path.resolve("apps/web");
const req = createRequire(path.join(web, "package.json"));
const esbuild = req(req.resolve("esbuild", { paths: [req.resolve("tsx")] }));
const { chromium, webkit, expect } = req("@playwright/test");
const origin = "https://publication-fixture.invalid";

async function main() {
  const mocks: Record<string, string> = {
    "next/navigation": "export const useRouter=()=>window.fixture.router;export const useSearchParams=()=>new URLSearchParams();",
    "next/link": "import React from 'react';export default function Link({href,prefetch,children,...props}){return <a {...props} href={href}>{children}</a>;}",
    "next/image": "import React from 'react';export default function Image({fill,sizes,priority,...props}){return <img {...props}/>;}",
    "@/lib/haptics": "export const hapticLight=async()=>{};",
    "@/lib/citas/citas-por-venir": "export const citasPorVenir=async()=>[];",
    "@/lib/supabase/client": "export const createClient=()=>({});",
    "@/lib/comunidades/media": "export const FIRMA_TTL_SEGUNDOS=3600;export const firmarImagenesComunidad=async()=>new Map();export const leerImagenes=()=>[];",
    "@/components/shared/favorite-button": "export const FavoriteButton=()=>null;",
    "@/app/(marketplace)/vender/actions": "export const toggleProductStatus=async(...args)=>{window.fixture.status.push(args);return {data:{}}};export const deleteProduct=async(id)=>{window.fixture.deleted.push(id);return {error:'fixture'};};",
    "@/app/(marketplace)/comunidades/actions": "export const alternarLike=async()=>{window.fixture.likes++;return {data:{le_di_like:window.fixture.likes%2===1,likes_count:window.fixture.likes%2}}};export const eliminarPublicacion=async(id)=>{window.fixture.deleted.push(id);return {data:{borrado:true}}};",
    "@/app/(marketplace)/comunidades/acciones-muro": "export const fijarPublicacion=async(id,fijada)=>({data:{fijada}});export const establecerPublicacionGuardada=async(id,guardada)=>{window.fixture.saves.push(guardada);if(window.fixture.deferSave)await new Promise(resolve=>window.fixture.finishSave=resolve);return window.fixture.failSave?{error:'fixture'}:{data:{guardada}}};",
  };
  const fixture = `import React,{useState} from 'react';import {createRoot} from 'react-dom/client';import {flushSync} from 'react-dom';
    import {PostCard} from './components/comunidades/post-card';import {GalleryTopBar} from './components/product/gallery-top-bar';
    const root=createRoot(document.getElementById('root'));
    const post={id:'post-id',community_id:'community-id',author_id:'owner',author_nombre:'Ana',author_foto:null,author_trust_level:null,community_nombre:'Vecinos',community_es_privada:true,cuerpo:'Texto privado de prueba',imagenes:[],created_at:new Date(Date.now()-36*60000).toISOString(),likes_count:0,comentarios_count:2,le_di_like:false,guardada:false};
    window.fixture={likes:0,saves:[],deleted:[],status:[],copied:[],shared:[],routes:[],guardadas:[],failSave:false,router:{push:r=>window.fixture.routes.push(r),refresh:()=>{},back:()=>{},replace:()=>{}}};
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>window.fixture.copied.push(text)},configurable:true});
    Object.defineProperty(navigator,'share',{value:async data=>window.fixture.shared.push(data),configurable:true});
    function DuplicateCards(){const[current,setCurrent]=useState(post);const change=(idOrPost,patch)=>setCurrent(prev=>({...prev,...(patch??idOrPost)}));return <>{[true,false].map(fijada=><PostCard key={String(fijada)} post={current} currentUserId='member' puedoReaccionar fijada={fijada} onCambio={change}/>)}</>}
    window.mount=role=>flushSync(()=>root.render(<main style={{padding:16,position:'relative',maxWidth:640,margin:'auto'}}>{role==='duplicate'?<DuplicateCards/>:role.startsWith('product')?<GalleryTopBar key={role} productId='product-id' productTitle='Producto' isFavorite={false} isOwner={role==='product-owner'} estatus='disponible' tipo='producto'/>:<PostCard key={role} post={{...post,...(role.startsWith('restricted')?{puedo_guardar:false,guardada:role==='restricted-saved'}:{})}} currentUserId={role==='guest'?null:role} puedoModerar={role==='moderator'||role==='admin'} puedoReaccionar={role!=='guest'} puedoFijar={role==='moderator'||role==='admin'} conComunidad onGuardada={(id,saved)=>window.fixture.guardadas.push(saved)}/>}</main>));`;
  const bundle = await esbuild.build({ stdin: { contents: fixture, loader: "tsx", resolveDir: web }, bundle: true, write: false, outdir: "fixture-output", platform: "browser", format: "iife", jsx: "automatic", tsconfig: path.join(web, "tsconfig.json"), define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" }, plugins: [{ name: "app-boundaries", setup(build: any) {
    build.onResolve({ filter: /.*/ }, (args: any) => Object.hasOwn(mocks, args.path) ? { path: args.path, namespace: "mock" } : undefined);
    build.onLoad({ filter: /.*/, namespace: "mock" }, (args: any) => ({ contents: mocks[args.path], loader: "tsx", resolveDir: web }));
  } }] });
  const postcss = createRequire(req.resolve("@tailwindcss/postcss"))("postcss");
  const cssFile = path.join(web, "app/globals.css");
  const { css } = await postcss([req("@tailwindcss/postcss")({ base: web })]).process(readFileSync(cssFile, "utf8"), { from: cssFile });
  let passed=0;
  const screenshots = process.env.PUBLICATION_SCREENSHOTS;
  for (const [name, engine] of motores({ chromium, webkit })) {
    const browser = await abrir(engine);
    try {
      for (const width of [375,900]) for(const dark of [false,true]) {
        if(screenshots && (name!=='chromium'||width!==375)) continue;
        const page=await browser.newPage({viewport:{width,height:812}});
        const errors: string[]=[];page.on("pageerror", (err: Error)=>errors.push(err.message));
        await page.route("**/*", async (route: any)=>route.request().isNavigationRequest()?route.fulfill({contentType:"text/html",body:`<!doctype html><html lang="es" class="${dark?'dark':''}"><meta name="viewport" content="width=device-width,initial-scale=1"><body><div id="root"></div></body></html>`}):route.abort());
        await page.goto(`${origin}/tecnologia/producto-fixture?from=publication`);
        await page.addStyleTag({content:css});
        for(const file of bundle.outputFiles.filter((f:any)=>f.path.endsWith('.css'))) await page.addStyleTag({content:file.text});
        await page.addScriptTag({content:bundle.outputFiles.find((f:any)=>f.path.endsWith('.js')).text});
        const mount=(role:string)=>page.evaluate((r:string)=>(window as any).mount(r),role);
        const trigger=page.getByRole('button',{name:'Más opciones',exact:true});
        const sheet=page.getByRole('dialog',{name:'Opciones de publicación'});
        const action=(label:string)=>sheet.getByRole('button',{name:label,exact:true});
        await mount('member');
        const card=page.locator('article');
        await expect(card.getByRole('button',{name:'Me gusta'})).toBeVisible();
        for(const control of [card.getByRole('button',{name:'Me gusta'}),card.getByRole('link',{name:/Comentar/})]) {
          const box=await control.boundingBox();assert.ok(box!.width>=44&&box!.height>=44);
        }
        assert.equal(await card.locator('.lucide-heart').evaluate((el:Element)=>getComputedStyle(el).width),'22px');
        assert.equal(await card.locator('.lucide-message-circle').evaluate((el:Element)=>getComputedStyle(el).width),'20px');
        assert.equal(await card.locator('time').innerText(),'hace 36 min');
        assert.equal(await card.locator('time').evaluate((el:Element)=>getComputedStyle(el).fontSize),'11px');
        await expect(card.getByText('Comentar',{exact:true})).toHaveCount(0);
        if(screenshots) await page.screenshot({path:path.join(screenshots,`vicino-publicacion-375-${dark?'dark':'light'}.png`)});
        await trigger.click();await expect(sheet).toBeVisible();
        if(screenshots) {
          if(!dark) {await page.waitForTimeout(350);await page.screenshot({path:path.join(screenshots,'vicino-opciones-publicacion-375-light.png')});}
          console.log(`CAPTURE ${name} ${width}px ${dark?'dark':'light'}`);passed++;await page.close();continue;
        }
        await expect(action('Borrar publicación')).toHaveCount(0);await expect(action('Reportar publicación')).toBeVisible();
        assert.equal(await sheet.evaluate((el:Element)=>getComputedStyle(el).animationDuration),'0.34s');
        await expect(action('Cancelar')).toHaveCount(0);
        await sheet.getByRole('button',{name:'Cerrar'}).click();await expect(sheet).toHaveCount(0);await expect(trigger).toBeFocused();
        await trigger.click();await page.keyboard.press('Escape');await expect(sheet).toHaveCount(0);await expect(trigger).toBeFocused();
        await trigger.click();await expect(sheet).toBeVisible();await sheet.evaluate(async (el:Element)=>{await Promise.all(el.getAnimations().map(animation=>animation.finished));});await page.mouse.click(1,1);await expect(sheet).toHaveCount(0);await expect(trigger).toBeFocused();
        await trigger.click();await action('Compartir publicación').click();
        const share=page.getByRole('dialog',{name:'Compartir publicación'});await expect(share).toContainText('Solo los integrantes');await expect(share.getByRole('button',{name:'Copiar enlace'})).toBeFocused();
        await share.getByRole('button',{name:'Copiar enlace'}).click();await expect(share).toHaveCount(0);
        assert.deepEqual(await page.evaluate(()=>(window as any).fixture.copied),[`${origin}/comunidades/community-id/publicacion/post-id`]);
        await card.getByRole('button',{name:'Me gusta'}).click();await expect(card.getByRole('button',{name:'Quitar me gusta'})).toHaveAttribute('aria-pressed','true');
        assert.equal(await card.getByRole('button',{name:'Quitar me gusta'}).locator('svg').evaluate((el:Element)=>getComputedStyle(el).fill),'rgb(255, 59, 48)');
        await trigger.click();await action('Guardar publicación').click();await expect(sheet).toHaveCount(0);
        await trigger.click();await expect(action('Quitar de guardadas')).toBeVisible();await action('Quitar de guardadas').click();await expect(sheet).toHaveCount(0);
        await page.evaluate(()=>(window as any).fixture.failSave=true);await trigger.click();await action('Guardar publicación').click();await expect(sheet).toHaveCount(0);await trigger.click();await expect(action('Guardar publicación')).toBeVisible();await page.keyboard.press('Escape');await expect(sheet).toHaveCount(0);
        assert.deepEqual(await page.evaluate(()=>(window as any).fixture.guardadas),[true,false]);
        await page.evaluate(() => { const f=(window as any).fixture;f.failSave=false;f.deferSave=true;f.likes=0; });
        await mount('duplicate');
        const copies=page.locator('article');
        await copies.first().getByRole('button',{name:'Más opciones'}).click();
        await action('Guardar publicación').click();
        await page.waitForFunction(() => typeof (window as any).fixture.finishSave === 'function');
        await copies.last().getByRole('button',{name:'Me gusta'}).click();
        await expect(copies.getByRole('button',{name:'Quitar me gusta'})).toHaveCount(2);
        await page.evaluate(() => {const f=(window as any).fixture;f.deferSave=false;f.finishSave();});
        await copies.first().getByRole('button',{name:'Más opciones'}).click();
        await expect(action('Quitar de guardadas')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(copies.getByRole('button',{name:'Quitar me gusta'})).toHaveCount(2);
        await copies.last().getByRole('button',{name:'Más opciones'}).click();
        await expect(action('Quitar de guardadas')).toBeVisible();
        await page.keyboard.press('Escape');

        for(const role of ['guest','owner','moderator','admin','restricted','restricted-saved']) {
          await mount(role);await trigger.click();await expect(sheet).toBeVisible();
          await expect(action('Guardar publicación')).toHaveCount(role==='guest'||role.startsWith('restricted')?0:1);
          await expect(action('Quitar de guardadas')).toHaveCount(role==='restricted-saved'?1:0);
          await expect(action('Borrar publicación')).toHaveCount(['owner','moderator','admin'].includes(role)?1:0);
          await expect(action('Reportar publicación')).toHaveCount(role==='owner'||role==='guest'?0:1);
          await expect(action('Fijar')).toHaveCount(role==='moderator'||role==='admin'?1:0);
          await page.keyboard.press('Escape');await expect(sheet).toHaveCount(0);
        }
        await mount('admin');await trigger.click();await action('Borrar publicación').click();
        const confirmation=page.getByRole('dialog',{name:'Borrar publicación'});await expect(confirmation).toBeVisible();await confirmation.getByRole('button',{name:'Cancelar'}).click();await expect(confirmation).toHaveCount(0);assert.deepEqual(await page.evaluate(()=>(window as any).fixture.deleted),[]);
        await trigger.click();await action('Borrar publicación').click();await confirmation.getByRole('button',{name:'Borrar',exact:true}).click();await expect(confirmation).toHaveCount(0);
        assert.deepEqual(await page.evaluate(()=>(window as any).fixture.deleted),['post-id']);
        await mount('product-owner');const productTrigger=page.getByRole('button',{name:'Mas opciones',exact:true});
        await productTrigger.dispatchEvent('pointerdown');await expect(sheet).toBeVisible();await expect(action('Editar publicación')).toBeVisible();await expect(action('Ocultar publicación')).toBeVisible();await expect(action('Marcar como agotada')).toBeVisible();await expect(action('Eliminar publicación')).toBeVisible();
        await action('Compartir').click();await expect(sheet).toHaveCount(0);assert.deepEqual(await page.evaluate(()=>(window as any).fixture.shared),[{title:'Producto',url:`${origin}/tecnologia/producto-fixture`}]);
        await productTrigger.click();await action('Eliminar publicación').click();const productConfirm=page.getByRole('dialog',{name:'¿Eliminar esta publicación?'});await expect(productConfirm).toBeVisible();await productConfirm.getByRole('button',{name:'Eliminar publicación'}).click();await expect(productConfirm.getByRole('alert')).toContainText('fixture');assert.deepEqual(await page.evaluate(()=>(window as any).fixture.deleted),['post-id','product-id']);
        await productConfirm.getByRole('button',{name:'Cancelar'}).click();await expect(productConfirm).toHaveCount(0);
        await mount('product-visitor');await productTrigger.click();await expect(action('Eliminar publicación')).toHaveCount(0);await expect(action('Reportar publicación')).toBeVisible();
        assert.deepEqual(errors,[]);console.log(`PASS ${name} ${width}px ${dark?'dark':'light'}`);passed++;await page.close();
      }
    } finally {await browser.close();}
  }
  console.log(`${screenshots?"PUBLICATION_OPTIONS_CAPTURES":"PUBLICATION_OPTIONS_UI"}=${passed}/${screenshots?2:8} (local fixture, RPC/auth mocked)`);
}
main().catch(err=>{console.error(err);process.exitCode=1;});
