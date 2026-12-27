// Real Next navigation; synthetic catalog actions and selling page. No remote writes.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { abrir, motores } from './lib/navegador.mjs';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..'),web=resolve(root,'apps/web');
const req=createRequire(resolve(web,'package.json'));
const {chromium,webkit}=req('@playwright/test');
const fixture=resolve(web,'test-results/plan29-next');
const normalized=p=>p.replaceAll('\\','/');
const imp=p=>JSON.stringify(normalized(resolve(web,p)));
async function file(path,content){const dest=resolve(fixture,path);await mkdir(dirname(dest),{recursive:true});await writeFile(dest,content);}
await file('package.json',JSON.stringify({private:true,scripts:{},dependencies:{next:req('next/package.json').version,react:req('react/package.json').version,'react-dom':req('react-dom/package.json').version}}));
await file('tsconfig.json',JSON.stringify({compilerOptions:{target:'ES2022',lib:['dom','esnext'],strict:true,noEmit:true,esModuleInterop:true,module:'esnext',moduleResolution:'bundler',jsx:'react-jsx',skipLibCheck:true,paths:{'@/*':[normalized(web)+'/*']}},include:['**/*.ts','**/*.tsx','.next/types/**/*.ts']}));
await file('next.config.mjs',`export default {experimental:{externalDir:true},typescript:{ignoreBuildErrors:true},webpack(config){config.resolve.alias['@']=${JSON.stringify(normalized(web))};return config;}};`);
// La regla de Tailwind a la que hay que ganarle para que lo oculto se vea sin JavaScript, y el body en columna, como el de la app.
const [oculto]=(await readFile(req.resolve('tailwindcss/preflight.css'),'utf8')).match(/\[hidden\][^}]*}/);
await file('app/layout.tsx',`import {Suspense} from 'react';import {Shell} from './shell';export default function Layout({children}){return <html><head><style>{${JSON.stringify('body{display:flex;flex-direction:column}@layer theme,base;@layer base{'+oculto+'}')}}</style></head><body><Suspense fallback={null}><Shell>{children}</Shell></Suspense></body></html>}`);
await file('app/shell.tsx',`'use client';import {useEffect,useRef} from 'react';import {usePathname,useSearchParams} from 'next/navigation';import Link from 'next/link';
import {createCommunityNavigationObserver} from ${imp('lib/navigation/retorno-comunidad.ts')};
import {NavigationPrefetch} from ${imp('components/layout/navigation-prefetch.tsx')};
import {SellLink} from ${imp('components/layout/sell-link.tsx')};
import {HuecoDePantalla} from ${imp('components/layout/hueco-de-pantalla.tsx')};
export function Shell({children}){const path=usePathname(),search=useSearchParams().toString(),observer=useRef(null);useEffect(()=>{const value=createCommunityNavigationObserver();observer.current=value;return()=>{observer.current=null;value.dispose();}},[]);useEffect(()=>{observer.current?.observe();},[path,search]);return <><NavigationPrefetch authenticated isVendedor/><Link href="/">Inicio</Link><SellLink id="nav-vender">Vender</SellLink><HuecoDePantalla>{children}</HuecoDePantalla></>}`);
await file('app/page.tsx',`import Link from 'next/link';import {AvisoEnRevision} from ${imp('components/shared/aviso-en-revision.tsx')};export default function Page(){return <><h1>Origen</h1><AvisoEnRevision/><Link href="/comunidades/one">Comunidad uno</Link><Link href="/comunidades/two">Comunidad dos</Link><Link href="/chat">Selector</Link></>}`);
await file('app/community-filter.tsx',`'use client';import {useState} from 'react';import {notifyCommunityNavigationReplacement} from ${imp('lib/navigation/retorno-comunidad.ts')};export function CommunityFilter(){const [active,setActive]=useState(false);return <><button onClick={()=>{setActive(true);const url=new URL(location.href);url.searchParams.set('tab','descubrir');history.replaceState(history.state,'',url.toString());notifyCommunityNavigationReplacement();}}>Filtrar comunidad</button>{active&&<p>Filtros aplicados</p>}</>}`);
await file('app/comunidades/[id]/page.tsx',`import Link from 'next/link';import {CommunityFilter} from '../../community-filter';import {CommunityBackButton} from ${imp('components/comunidades/community-back-button.tsx')};export default async function Page({params}){const {id}=await params;return <><h1>Comunidad {id}</h1><CommunityBackButton id={id}/><CommunityFilter/><Link href={'/comunidades/'+id+'/administrar'}>Administrar</Link></>}`);
await file('app/comunidades/[id]/administrar/page.tsx',`import {CommunityBackButton} from ${imp('components/comunidades/community-back-button.tsx')};export default async function Page({params}){const {id}=await params;return <><h1>Administrar {id}</h1><CommunityBackButton id={id} admin/></>}`);
await file('app/vender/loading.tsx',`export {default} from ${imp('app/(marketplace)/vender/loading.tsx')};`);
await file('app/vender/page.tsx',`import {connection} from 'next/server';export default async function Page(){await connection();await new Promise(r=>setTimeout(r,700));return <><h1>Formulario sintético listo</h1><input aria-label="Título"/></>}`);
await file('app/centro-de-ayuda/loading.tsx',`export {default} from ${imp('app/(marketplace)/centro-de-ayuda/loading.tsx')};`);
await file('app/centro-de-ayuda/page.tsx',`import {connection} from 'next/server';export default async function Page(){await connection();await new Promise(r=>setTimeout(r,3000));return <><h1>Ayuda sintética</h1>{Array.from({length:60},(_,i)=><p key={i}>{'Respuesta '+i+'. '+'Texto de relleno. '.repeat(15)}</p>)}<section id="contacto"><h2>Escríbenos</h2></section></>}`);
await file('app/chat/selector.tsx',await readFile(resolve(web,'app/(marketplace)/chat/[id]/chat-product-selector.tsx'),'utf8'));
// El selector pide por su ruta: aquí contestan las acciones sintéticas de abajo.
await file('app/api/chat/producto/route.ts',`import {getChatProducts,selectChatProduct} from '../../../chat/actions';export async function POST(request){return Response.json(await getChatProducts(await request.json()));}export async function PATCH(request){return Response.json(await selectChatProduct(await request.json()));}`);
await file('app/chat/page.tsx',`import {Demo} from './demo';export default async function Page({searchParams}){const p=await searchParams;return <Demo mode={p.mode||'both'}/>}`);
await file('app/chat/demo.tsx',`'use client';import {useState} from 'react';import {ChatProductSelector} from './selector';export function Demo({mode}){const [active,setActive]=useState({product:null,revision:0});return <><ChatProductSelector chatId={mode} currentUserId="a" active={active} onSelected={setActive}/><p data-testid="active">{active.product?.titulo||'Sin aplicar'}</p></>}`);
await file('app/chat/actions.ts',`'use server';export async function getChatProducts({chatId,sellerId,query}){await new Promise(r=>setTimeout(r,sellerId==='a'?400:30));const sellers=chatId==='none'?[]:chatId==='one'?[{id:'b',nombre:'Beatriz',foto:null}]:[{id:'a',nombre:'Ana',foto:null},{id:'b',nombre:'Beatriz',foto:null}];const selected=sellers.some(s=>s.id===sellerId)?sellerId:sellers.length===1?sellers[0].id:null;return {sellers,sellerId:selected,data:!selected||query?[ ]:[{id:selected+'-1',titulo:'Producto de '+selected,creador_id:selected,estatus:'disponible',is_hidden:false}]};}export async function selectChatProduct({productId,expectedRevision}){return {data:{product:{id:productId,titulo:'Aplicado '+productId,creador_id:productId[0]},revision:expectedRevision+1}};}`);
const nextBin=req.resolve('next/dist/bin/next');
const env={...process.env,NEXT_TELEMETRY_DISABLED:'1'};
const logs=[];
function child(args){const proc=spawn(process.execPath,[nextBin,...args],{cwd:fixture,env,stdio:['ignore','pipe','pipe']});proc.stdout.on('data',b=>logs.push(b.toString()));proc.stderr.on('data',b=>logs.push(b.toString()));return proc;}
const build=child(['build','--webpack']);
const code=await new Promise(r=>build.on('exit',r));await writeFile(resolve(fixture,'build.log'),logs.join(''));
if(code!==0)throw new Error('Fixture Next build failed: '+logs.join('').slice(-5000));
console.log('Next fixture build exit 0 (type checking disabled only for generated fixture; application checked separately)');
const port=4199,url='http://127.0.0.1:'+port,server=child(['start','-p',String(port)]);
const results=[];
try{
 for(let i=0;i<60;i++){try{if((await fetch(url)).ok)break}catch{}await new Promise(r=>setTimeout(r,500));}
 for(const [engine,driver] of motores({chromium,webkit})){
  const browser=await abrir(driver);
  try{
   const page=await browser.newPage();page.setDefaultTimeout(15000);
   page.on('pageerror',error=>console.error('Browser error:',error.message));
   await page.goto(url);await page.getByRole('heading',{name:'Origen'}).waitFor();
   for(let i=0;i<5;i++){
    await page.getByRole('link',{name:'Comunidad uno',exact:true}).click();await page.getByRole('link',{name:'Administrar',exact:true}).click();
    await page.getByRole('heading',{name:'Administrar one'}).waitFor();
    if(i===2)await page.reload();
    await page.getByRole('button',{name:'Volver a la comunidad'}).click();await page.getByRole('heading',{name:'Comunidad one'}).waitFor();
    await page.getByRole('button',{name:'Volver',exact:true}).click();await page.getByRole('heading',{name:'Origen'}).waitFor();
   }
   results.push({engine,case:'five Next cycles including reload',pass:true});
   await page.getByRole('link',{name:'Comunidad uno',exact:true}).click();await page.getByRole('heading',{name:'Comunidad one'}).waitFor();
   await page.waitForFunction(()=>!!history.state?.vicinoCommunityNavigation?.entryId);
   const entryBefore=await page.evaluate(()=>({length:history.length,id:history.state.vicinoCommunityNavigation.entryId}));
   await page.getByRole('button',{name:'Filtrar comunidad',exact:true}).click();await page.getByText('Filtros aplicados',{exact:true}).waitFor();
   assert.equal(new URL(page.url()).searchParams.get('tab'),'descubrir');
   const entryAfter=await page.evaluate(()=>({length:history.length,id:history.state.vicinoCommunityNavigation.entryId}));
   assert.deepEqual(entryAfter,entryBefore);await page.getByRole('button',{name:'Volver',exact:true}).click();await page.getByRole('heading',{name:'Origen'}).waitFor();
   assert.equal(new URL(page.url()).pathname,'/');results.push({engine,case:'same-entry community filter keeps origin without a history push',pass:true});
   await page.goto(url+'/comunidades/two/administrar');await page.getByRole('button',{name:'Volver a la comunidad'}).click();await page.getByRole('heading',{name:'Comunidad two'}).waitFor();await page.getByRole('button',{name:'Volver',exact:true}).click();await page.getByRole('heading',{name:'Origen'}).waitFor();
   results.push({engine,case:'direct admin fallback',pass:true});
   await page.getByRole('link',{name:'Comunidad dos'}).click();await page.getByRole('link',{name:'Administrar',exact:true}).click();await page.getByRole('heading',{name:'Administrar two'}).waitFor();await page.goBack();await page.getByRole('heading',{name:'Comunidad two'}).waitFor();await page.goForward();await page.getByRole('button',{name:'Volver a la comunidad'}).click();await page.getByRole('button',{name:'Volver',exact:true}).click();await page.getByRole('heading',{name:'Origen'}).waitFor();
   results.push({engine,case:'browser back-forward retains provenance',pass:true});
   await page.goto(url+'/chat');await page.getByText('Elige quién vende para ver sus productos.').waitFor();
   await page.getByRole('button',{name:'Ana · Tú'}).click();await page.getByRole('button',{name:'Beatriz',exact:true}).click();
   await page.getByRole('option',{name:'Producto de b'}).waitFor({state:'attached'});await page.waitForTimeout(600);assert.equal(await page.getByRole('option',{name:'Producto de a'}).count(),0);
   await page.getByRole('combobox').selectOption('b-1');await page.getByRole('button',{name:'Aplicar producto'}).click();await page.getByTestId('active').filter({hasText:'Aplicado b-1'}).waitFor();
   results.push({engine,case:'seller change ignores stale response; apply explicit',pass:true});
   await page.goto(url+'/chat?mode=one');await page.getByRole('option',{name:'Producto de b'}).waitFor({state:'attached'});assert.equal(await page.getByRole('button',{name:'Beatriz',exact:true}).count(),0);
   await page.getByLabel('Buscar producto').fill('missing');await page.getByRole('button',{name:'Buscar',exact:true}).click();await page.getByText('Este vendedor no tiene productos disponibles para esta búsqueda.').waitFor();
   results.push({engine,case:'single fixed seller and empty search',pass:true});
   await page.goto(url+'/chat?mode=none');await page.getByText('Ningún participante tiene productos disponibles.').waitFor();results.push({engine,case:'no eligible sellers',pass:true});
   const cold=await browser.newPage();cold.setDefaultTimeout(15000);await cold.goto(url+'/chat?mode=none');
   await cold.getByText('Ningún participante tiene productos disponibles.').waitFor();
   const historyBefore=await cold.evaluate(()=>history.length);
   await cold.locator('#nav-vender').evaluate(el=>{el.click();el.click()});
   await cold.locator('[data-navigation-feedback="sell"]').first().waitFor();
   await cold.getByRole('heading',{name:'Formulario sintético listo'}).waitFor();await cold.getByLabel('Título').fill('usable');assert.equal(new URL(cold.url()).pathname,'/vender');
   assert.equal(await cold.evaluate(()=>history.length),historyBefore+1);
   results.push({engine,case:'native-style click and duplicate click reach Next selling route',pass:true});
   await cold.close();await page.close();
   // El esqueleto no estorba: dice a dónde se va, el enlace con «#» llega a su parte y sin JavaScript se lee la página.
   const pideEsqueleto=r=>{const h=r.headers();return new URL(r.url()).pathname==='/centro-de-ayuda'&&h['next-router-prefetch']==='1'&&!h['next-router-segment-prefetch'];};
   const seVeContacto=p=>p.waitForFunction(()=>{const parte=document.getElementById('contacto')?.getBoundingClientRect();return !!parte&&parte.top>=0&&parte.bottom<=innerHeight;});
   const ayuda=await browser.newPage({viewport:{width:375,height:640}});ayuda.setDefaultTimeout(15000);
   const esqueleto=ayuda.waitForResponse(r=>pideEsqueleto(r.request()));await ayuda.goto(url);
   // Ya llegó; un momento más, para que Next lo guarde.
   await (await esqueleto).finished();await ayuda.waitForTimeout(200);await ayuda.getByRole('link',{name:'escríbenos'}).click();
   await ayuda.getByRole('heading',{name:'Cargando el centro de ayuda'}).waitFor();
   await ayuda.waitForFunction(()=>document.querySelector('next-route-announcer')?.shadowRoot?.textContent==='Cargando el centro de ayuda');
   results.push({engine,case:'route announcer names the screen while its skeleton shows',pass:true});
   await seVeContacto(ayuda);
   results.push({engine,case:'link with a hash reaches its section past the skeleton',pass:true});await ayuda.close();
   // Con red lenta se toca antes de que llegue el esqueleto, y él llega antes que la pantalla: Next deja vacío su lugar.
   const pronto=await browser.newPage({viewport:{width:375,height:640}});pronto.setDefaultTimeout(15000);
   let soltar,pedido;const tocado=new Promise(r=>{soltar=r;}),enCamino=new Promise(r=>{pedido=r;});
   const llegoEsqueleto=pronto.waitForResponse(r=>pideEsqueleto(r.request())).then(r=>r.finished());
   await pronto.route('**/centro-de-ayuda?*',async ruta=>{
    if(pideEsqueleto(ruta.request())){pedido();await tocado;}
    else if(!ruta.request().headers()['next-router-prefetch']){await llegoEsqueleto;await pronto.waitForTimeout(200);}
    await ruta.continue();
   });
   await pronto.goto(url);await enCamino;await pronto.getByRole('link',{name:'escríbenos'}).click();
   // Recién tocado, React todavía puede esperar a la pantalla en vez de vaciar su lugar: un momento después ya no.
   await pronto.waitForTimeout(300);soltar();
   await pronto.getByRole('status').filter({hasText:'Abriendo…'}).waitFor();await seVeContacto(pronto);assert.equal(await pronto.getByText('Abriendo…').count(),0);
   results.push({engine,case:'a tap before the skeleton arrives is not left blank and reaches its section',pass:true});await pronto.close();
   const sinJs=await browser.newPage({javaScriptEnabled:false});sinJs.setDefaultTimeout(15000);await sinJs.goto(url+'/centro-de-ayuda');
   const leida=sinJs.getByRole('heading',{name:'Ayuda sintética'});await leida.waitFor();assert.equal(await sinJs.getByRole('heading',{name:'Cargando el centro de ayuda'}).count(),0);
   assert((await leida.boundingBox()).y<(await sinJs.getByRole('link',{name:'Inicio'}).boundingBox()).y);
   results.push({engine,case:'without JavaScript the page reads first and its skeleton does not show',pass:true});await sinJs.close();
  }finally{await browser.close();}
 }
 console.log(JSON.stringify({cases:results.length,results},null,2));
}finally{server.kill();await writeFile(resolve(fixture,'results.json'),JSON.stringify(results,null,2));await writeFile(resolve(fixture,'server.log'),logs.join(''));}
