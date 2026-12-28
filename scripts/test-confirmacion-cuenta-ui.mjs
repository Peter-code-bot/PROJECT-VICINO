// Real /confirmar-cuenta page and client form in a local production React bundle.
// Also a screen left open while a legal text changes (/pantalla-abierta), with invented
// versions 90.1 and 90.2 next to the real ones.
// Auth, RPC, Server Actions and Next navigation are controlled boundaries.
// This is not a real Auth/RSC/native-device or remote database validation.
// node scripts/test-confirmacion-cuenta-ui.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { abrir, motor } from './lib/navegador.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const web = resolve(root, 'apps/web');
const req = createRequire(resolve(web, 'package.json'));
const rootReq = createRequire(resolve(root, 'package.json'));
const { build } = createRequire(rootReq.resolve('tsx/package.json'))('esbuild');
const navegador = motor(req('@playwright/test'));
const tailwind = req('@tailwindcss/postcss');
const postcss = createRequire(req.resolve('@tailwindcss/postcss'))('postcss');
const out = resolve(web, 'test-results/confirmacion-cuenta');
await mkdir(out, { recursive: true });

const navigation = `
export class FixtureRedirect extends Error { constructor(href){super('Fixture redirect');this.href=href;} }
export function redirect(href){throw new FixtureRedirect(href);}
const move=href=>{window.__fixture.trace.push({action:'replace',href});history.replaceState({},'',href);};
export function useRouter(){return {replace:move,refresh:()=>{window.__fixture.trace.push({action:'refresh'});window.__render();}};}
export function useSearchParams(){return new URLSearchParams(location.search);}
`;
const auth = `
export function createClient(){return {
 auth:{getUser:async()=>({data:{user:window.__fixture.userId?{id:window.__fixture.userId}:null}})},
 from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:{id:window.__fixture.userId},error:null})})})}),
 rpc:name=>name==='mi_perfil'?{select:()=>({maybeSingle:async()=>({data:{has_seen_onboarding:window.__fixture.enUso},error:null})})}:(async()=>{const f=window.__fixture;f.trace.push({action:'legal-read',name});return {
  error:f.rpcError?{message:'Controlled RPC unavailable'}:null,
  data:{confirmed:f.confirmed,documents:[{documento:'terminos',version:f.terminosVersion,confirmada:f.confirmed},{documento:'aviso',version:f.avisoVersion,confirmada:f.confirmed}]}
 };})()
};}
`;
const legal = `
export async function confirmarDocumentosCuenta(input){
 const f=window.__fixture;f.trace.push({action:'confirm',input:structuredClone(input)});
 if(f.userId!==input.expectedUserId)return {error:'La cuenta cambió. Recarga antes de continuar.'};
 if(f.mode==='timeout'){
  if(!f.confirmed){f.confirmed=true;f.writes++;}
  return new Promise(()=>{});
 }
 await new Promise(done=>setTimeout(done,f.delay));
 if(f.failures>0){f.failures--;return {error:'No pudimos guardar tu confirmación. Intenta de nuevo.'};}
 if(input.terminosVersion!==f.terminosVersion||input.avisoVersion!==f.avisoVersion)
  return {error:'Los documentos cambiaron. Recarga y revisa las versiones actuales.'};
 if(!f.confirmed){f.confirmed=true;f.writes++;}
 return {success:true};
}
`;
const bundle = await build({
  stdin: { resolveDir: web, loader: 'tsx', contents: `
import {createRoot} from 'react-dom/client';
import ConfirmarCuentaPage from './app/(auth)/confirmar-cuenta/page';
import {TEXTOS_LEGALES} from '@vicino/shared';
import {BannerCambioLegal} from './components/legal/banner-cambio-legal';
import {CambioLegalEnPantalla} from './components/legal/cambio-legal-en-pantalla';
import {Toaster} from 'sonner';
const TERMINOS_VERSION=TEXTOS_LEGALES.terminos[0].version,AVISO_PRIVACIDAD_VERSION=TEXTOS_LEGALES.aviso[0].version;
const params=new URLSearchParams(location.search);
window.__fixture={trace:[],writes:0,mode:params.get('mode')||'success',userId:params.get('auth')==='none'?null:'00000000-0000-4000-8000-000000000001',
 delay:Number(params.get('delay')||0),failures:Number(params.get('fail')||0),confirmed:params.get('confirmed')==='1',enUso:params.get('enUso')==='1',rpcError:params.get('rpcError')==='1',
 terminosVersion:params.get('stale')==='1'?'999.0':TERMINOS_VERSION,avisoVersion:AVISO_PRIVACIDAD_VERSION,
 expectedVersions:{terminos:TERMINOS_VERSION,aviso:AVISO_PRIVACIDAD_VERSION}};
const pedir=window.fetch;window.__enElAire=0;
window.fetch=(...datos)=>{window.__enElAire++;return pedir(...datos).finally(()=>{window.__enElAire--;});};
const app=createRoot(document.getElementById('fixture-root'));
const ANUNCIADOS=JSON.parse(params.get('anunciados')||'[]').map(([documento,version,vigente_desde])=>({documento,version,vigente_desde,resumen:'Explica cómo funciona la compra de prueba.'}));
function PantallaAbierta(){return <main className="mx-auto max-w-md pb-10"><BannerCambioLegal avisos={ANUNCIADOS}/>
 <CambioLegalEnPantalla userId={window.__fixture.userId} avisos={ANUNCIADOS}/><Toaster richColors position="bottom-center"/>
 <div className="space-y-3 p-4"><h1 className="font-heading text-2xl font-bold">Publicar</h1>
 <label className="block text-sm">Descripción<textarea className="mt-1 block min-h-32 w-full rounded-xl border border-border bg-card p-3 text-foreground"/></label></div></main>;}
let generation=0;
window.__render=async()=>{
 const current=++generation;
 if(location.pathname==='/pantalla-abierta'){app.render(<PantallaAbierta/>);return;}
 if(location.pathname!=='/confirmar-cuenta'){app.render(<main><h1>Destino de prueba</h1><p>{location.pathname+location.search}</p></main>);return;}
 try{
  const content=await ConfirmarCuentaPage({searchParams:Promise.resolve({next:new URLSearchParams(location.search).get('next')||undefined})});
  if(current===generation)app.render(content);
 }catch(error){
  if(error.href){window.__fixture.trace.push({action:'server-redirect',href:error.href});history.replaceState({},'',error.href);window.__render();}
  else{window.__fixture.error=error.message;throw error;}
 }
};
window.addEventListener('popstate',window.__render);window.__render();
` },
  bundle: true, write: false, format: 'iife', platform: 'browser', jsx: 'automatic',
  define: { 'process.env': '{}', 'process.env.NODE_ENV': '"production"' },
  alias: { '@': web, '@vicino/shared': resolve(root, 'packages/shared/src/index.ts'), '@vicino/shared/src': resolve(root, 'packages/shared/src') },
  plugins: [{ name: 'explicit-local-boundaries', setup(b) {
    b.onLoad({ filter: /[\\/]app[\\/]actions[\\/]legal\.ts$/ }, () => ({ loader: 'tsx', resolveDir: web, contents: legal }));
    b.onLoad({ filter: /[\\/]confirmar-cuenta[\\/]acciones\.ts$/ }, () => ({ contents: "export async function olvidarDesvios(){window.__fixture.trace.push({action:'olvidar'});}" }));
    // La lista de verdad y, detrás, dos versiones que solo existen aquí.
    b.onLoad({ filter: /[\\/]constants[\\/]privacy\.ts$/ }, async a => ({ loader: 'ts', contents: `${await readFile(a.path, 'utf8')}
for (const textos of Object.values(TEXTOS_LEGALES)) textos.push({ version: '90.1', actualizado: 'hoy' }, { version: '90.2', actualizado: 'mañana' });` }));
    b.onLoad({ filter: /[\\/]hooks[\\/]use-logout\.ts$/ }, () => ({ loader: 'tsx', resolveDir: web, contents: `export const useLogout=()=>async()=>{window.__fixture.trace.push({action:'logout'});window.__fixture.userId=null;history.replaceState({},'','/login');window.__render();return {};};` }));
    b.onResolve({ filter: /^(next\/link|next\/navigation|@\/lib\/supabase\/server|@sentry\/nextjs)$/ }, a => ({ path: a.path, namespace: 'fixture' }));
    b.onLoad({ filter: /.*/, namespace: 'fixture' }, a => ({ loader: 'tsx', resolveDir: web, contents:
      a.path === 'next/navigation' ? navigation : a.path === '@/lib/supabase/server' ? auth :
      a.path === '@sentry/nextjs' ? 'export const captureException=()=>{};export const captureMessage=()=>{};' :
      `export default function Link({href,children,prefetch,...props}){return <a {...props} href={href} onClick={event=>{if(!props.target){event.preventDefault();history.pushState({},'',href);window.__render();}}}>{children}</a>;}`,
    }));
  } }],
});
const cssFile = resolve(web, 'app/globals.css');
const css = (await postcss([tailwind({ base: web })]).process(await readFile(cssFile, 'utf8'), { from: cssFile })).css;
const html = `<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><link rel="stylesheet" href="/style.css"><body class="font-sans antialiased bg-background text-foreground"><div id="fixture-root"></div><script src="/bundle.js"></script></body></html>`;
const server = createServer((request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname;
  if (path === '/bundle.js') { response.setHeader('Content-Type', 'text/javascript; charset=utf-8'); response.end(bundle.outputFiles[0].text); return; }
  if (path === '/style.css') { response.setHeader('Content-Type', 'text/css; charset=utf-8'); response.end(css); return; }
  response.setHeader('Content-Type', 'text/html; charset=utf-8'); response.end(html);
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const base = `http://127.0.0.1:${server.address().port}`;
console.log(`Confirmación de cuenta simulated local preview: ${base}`);
const results = [];
let browser;
const destination = '/bienvenida?next=%2Fbuscar%3Fq%3Dmesa';
const path = options => `/confirmar-cuenta?next=${encodeURIComponent(destination)}${options ? '&' + options : ''}`;
const trace = page => page.evaluate(() => window.__fixture.trace);
const attemptCount = page => page.evaluate(() => window.__fixture.trace.filter(item => item.action === 'confirm').length);

async function runCase(name, options, fn, { viewport = { width: 375, height: 812 }, theme = 'light', clock = false, screen } = {}) {
  const page = await browser.newPage({ viewport, hasTouch: viewport.width < 600 });
  page.setDefaultTimeout(10000);
  const pageErrors = [], external = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.route('**/*', route => {
    if (route.request().url().startsWith(base)) return route.continue();
    external.push(route.request().url()); return route.abort();
  });
  if (clock) await page.clock.install(clock === true ? undefined : clock);
  let result = { name, viewport, theme };
  try {
    await page.goto(base + (screen ?? path(options))); await page.locator('h1').waitFor();
    await page.evaluate(theme => document.documentElement.classList.toggle('dark', theme === 'dark'), theme);
    await fn(page);
    const layout = await page.evaluate(() => {
      const heading = document.querySelector('h1').getBoundingClientRect();
      const column = document.querySelector('main > div')?.getBoundingClientRect();
      return { headingTop: heading.top, column: column?.toJSON(), overflow: document.documentElement.scrollWidth > innerWidth + 1 };
    });
    assert.equal(layout.overflow, false, 'horizontal overflow');
    assert.equal(pageErrors.length, 0, pageErrors.join('; '));
    assert.equal(external.length, 0, 'Unexpected remote request');
    result = { ...result, passed: true, layout, trace: await trace(page), writes: await page.evaluate(() => window.__fixture.writes) };
    console.log(`PASS ${name}`);
  } catch (error) {
    result = { ...result, passed: false, error: error.message, trace: await trace(page).catch(() => []) };
    console.log(`FAIL ${name}: ${error.message}`);
  }
  result.pageErrors = pageErrors; result.external = external;
  await page.screenshot({ path: resolve(out, name + '.png'), fullPage: true }).catch(() => {});
  await page.close(); results.push(result);
}
async function checkBoth(page) {
  await page.getByRole('checkbox', { name: /Acepto los/ }).check();
  await page.getByRole('checkbox', { name: /He leído el/ }).check();
}
async function assertContext(page) {
  assert.equal(new URL(page.url()).pathname, '/confirmar-cuenta');
  assert.equal(new URL(page.url()).searchParams.get('next'), destination);
  assert.equal(await page.getByRole('checkbox', { name: /Acepto los/ }).isChecked(), true);
  assert.equal(await page.getByRole('checkbox', { name: /He leído el/ }).isChecked(), true);
}

// ---- A screen left open when the change arrives ----
const MEDIANOCHE = '2030-01-26T06:00:00Z';
/** Ten minutes before, with something written. The database answers through /api/session/legal. */
async function runOpenScreen(name, fn, { anunciados = [['terminos', '90.1', MEDIANOCHE]], ...more } = {}) {
  await runCase(name, '', async page => {
    const versions = await page.evaluate(() => window.__fixture.expectedVersions);
    const antes = { vigentes: versions, cambiaron: [] };
    const api = { estado: antes, antes, despues: { vigentes: { ...versions, terminos: '90.1' }, cambiaron: ['terminos'] }, preguntas: 0, aceptadas: [], alAceptar: { success: true } };
    await page.route('**/api/session/legal', route => {
      const request = route.request();
      if (request.method() === 'GET') { api.preguntas++; return api.estado ? route.fulfill({ json: api.estado }) : route.abort(); }
      const pedido = request.postDataJSON();
      api.aceptadas.push(pedido);
      const contesta = typeof api.alAceptar === 'function' ? api.alAceptar(pedido) : api.alAceptar;
      return contesta ? route.fulfill({ json: contesta }) : route.abort();
    });
    // Sin buscarlo por su papel: con la ventana abierta, lo de abajo no existe para un lector de pantalla.
    const texto = page.locator('textarea');
    await texto.fill('Mesa de madera, casi nueva');
    await fn(page, api, page.getByRole('button', { name: 'Revisar', exact: true }));
    assert.equal(await texto.inputValue(), 'Mesa de madera, casi nueva', 'what the person wrote stays');
    assert.equal(new URL(page.url()).pathname, '/pantalla-abierta', 'nobody is taken out of the screen');
  }, { clock: { time: new Date(Date.parse(MEDIANOCHE) - 600_000) }, screen: `/pantalla-abierta?anunciados=${encodeURIComponent(JSON.stringify(anunciados))}`, ...more });
}
/** The finger reaches 44 px even if the drawing is smaller. */
const reaches44 = locator => locator.evaluate(element => {
  const box = element.getBoundingClientRect(), x = box.left + box.width / 2, y = box.top + box.height / 2;
  return [[0, -21], [0, 21], [-21, 0], [21, 0]].every(([dx, dy]) => element.contains(document.elementFromPoint(x + dx, y + dy)));
});
/** Hasta que la página no espera respuesta de nadie: si el reloj salta con una petición en el aire, la da por perdida. */
const settle = page => page.evaluate(async () => {
  const turno = () => new Promise(done => { const canal = new MessageChannel(); canal.port1.onmessage = done; canal.port2.postMessage(0); });
  for (let tranquilos = 0; tranquilos < 5; tranquilos = window.__enElAire ? 0 : tranquilos + 1) await turno();
});
// Como la base: solo recibe las versiones que valen en ese momento.
const comoLaBase = estado => ({ terminosVersion, avisoVersion }) =>
  terminosVersion === estado.vigentes.terminos && avisoVersion === estado.vigentes.aviso
    ? { success: true } : { error: 'Los documentos cambiaron. Recarga y revisa las versiones actuales.' };
/** Una hora después de los Términos cambia también el Aviso. */
const DOS_FECHAS = { anunciados: [['terminos', '90.1', MEDIANOCHE], ['aviso', '90.2', '2030-01-26T07:00:00Z']] };
const LOS_DOS = { vigentes: { terminos: '90.1', aviso: '90.2' }, cambiaron: ['terminos', 'aviso'] };

try {
  browser = await abrir(navegador);
  for (const [name, viewport, theme] of [['open-screen-accepts-without-leaving-mobile-light', { width: 375, height: 812 }, 'light'], ['open-screen-accepts-without-leaving-desktop-dark', { width: 1280, height: 800 }, 'dark']]) {
    await runOpenScreen(name, async (page, api, revisar) => {
      const leer = page.getByRole('link', { name: 'Leer el documento', exact: true });
      assert.equal(await leer.getAttribute('href'), '/terminos/proximos');
      assert.equal(await page.getByText('26 de enero de 2030', { exact: true }).isVisible(), true);
      assert.equal(await reaches44(leer), true); assert.equal(await reaches44(page.getByRole('button', { name: 'Cerrar el aviso', exact: true })), true);
      await page.screenshot({ path: resolve(out, name + '-anuncio.png') });
      // El reloj de la página también avanza mientras carga: con el equipo ocupado, un salto fijo se pasaba de la fecha.
      const falta = Date.parse(MEDIANOCHE) - await page.evaluate(() => Date.now());
      await page.clock.fastForward(falta - 1_000); await settle(page);
      assert.equal(api.preguntas, 0, 'one second before the date nothing is asked');
      // A screen reader reads what arrives in a region it already knew.
      await page.evaluate(() => { document.querySelector('[role="status"][aria-live="polite"]:empty').dataset.known = ''; });
      api.estado = api.despues;
      await page.clock.fastForward(5_000);
      await revisar.waitFor();
      assert.equal(await page.locator('[data-known]').getByText('Cambiaron los Términos y Condiciones', { exact: true }).isVisible(), true);
      assert.equal(await reaches44(revisar), true);
      await page.screenshot({ path: resolve(out, name + '-aviso.png') });
      await revisar.click();
      const ventana = page.getByRole('dialog', { name: 'Cambiaron los Términos y Condiciones', exact: true });
      await ventana.waitFor();
      assert.equal(await ventana.getByRole('link', { name: 'Términos y Condiciones', exact: true }).getAttribute('href'), '/terminos?version=90.1');
      await page.clock.runFor(300);
      await page.screenshot({ path: resolve(out, name + '-ventana.png') });
      await checkBoth(page); await ventana.getByRole('button', { name: 'Aceptar y continuar', exact: true }).click();
      await ventana.waitFor({ state: 'detached' });
      await page.getByText('Listo. Ya puedes seguir donde ibas.', { exact: true }).waitFor();
      assert.equal(await revisar.count(), 0);
      await page.clock.runFor(50);
      assert.equal(await page.locator('textarea').evaluate(element => element === document.activeElement), true, 'focus returns to where the person was writing');
      assert.deepEqual(api.aceptadas, [{ expectedUserId: '00000000-0000-4000-8000-000000000001', terminosVersion: '90.1', avisoVersion: api.antes.vigentes.aviso, aceptaTerminos: true, acusaAviso: true }]);
      const acciones = (await trace(page)).map(({ action }) => action);
      assert.equal(acciones.includes('olvidar'), true, 'links already diverted are forgotten');
      assert.equal(acciones.includes('replace'), false);
      // Once the database says it is confirmed, it stops asking.
      api.estado = { ...api.despues, cambiaron: [] };
      await page.clock.fastForward(61_000); await settle(page);
      const preguntas = api.preguntas;
      await page.clock.fastForward(3_600_000); await settle(page);
      assert.equal(api.preguntas, preguntas); assert.equal(await revisar.count(), 0);
    }, { viewport, theme });
  }
  await runOpenScreen('open-screen-believes-the-database-not-the-phone', async (page, api, revisar) => {
    // The phone is ahead: for it the day has come, for the database it has not.
    await page.clock.fastForward(603_000); await settle(page);
    assert.equal(api.preguntas, 1); assert.equal(await revisar.count(), 0);
    api.estado = api.despues;
    await page.clock.fastForward(125_000);
    await revisar.waitFor(); assert.equal(api.preguntas, 2);
  });
  await runOpenScreen('open-screen-without-network-asks-again', async (page, api, revisar) => {
    api.estado = null;
    await page.clock.fastForward(603_000); await settle(page);
    assert.equal(await revisar.count(), 0);
    api.estado = api.despues;
    await page.clock.fastForward(125_000);
    await revisar.waitFor();
    // Neither does accepting without network lose anything.
    api.alAceptar = null;
    await revisar.click(); await checkBoth(page);
    await page.getByRole('button', { name: 'Aceptar y continuar', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: 'No pudimos comprobar si se guardó.' }).waitFor();
    for (const box of await page.getByRole('checkbox').all()) assert.equal(await box.isChecked(), true);
  });
  await runOpenScreen('open-screen-hidden-asks-when-it-comes-back', async (page, api, revisar) => {
    const show = visible => page.evaluate(visible => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (visible ? 'visible' : 'hidden') });
      document.dispatchEvent(new Event('visibilitychange'));
    }, visible);
    await show(false); api.estado = api.despues;
    await page.clock.fastForward(86_400_000); await settle(page);
    assert.equal(api.preguntas, 0);
    await show(true); await revisar.waitFor(); assert.equal(api.preguntas, 1);
  });
  await runOpenScreen('open-screen-keyboard-closes-only-its-window', async (page, api, revisar) => {
    // What a window of the app already open would hear.
    await page.evaluate(() => { window.__escapes = 0; document.addEventListener('keydown', event => { if (event.key === 'Escape') window.__escapes++; }); });
    api.estado = api.despues;
    await page.clock.fastForward(603_000); await revisar.waitFor();
    await revisar.focus(); await page.keyboard.press('Enter');
    const ventana = page.getByRole('dialog'); await ventana.waitFor();
    // The back button of Android sends an Escape to the document itself (components/capacitor-init.tsx).
    for (const close of [() => page.keyboard.press('Escape'), () => page.evaluate(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); })]) {
      await close(); await ventana.waitFor({ state: 'detached' }); await page.clock.runFor(50);
      assert.equal(await page.evaluate(() => window.__escapes), 0);
      assert.equal(await revisar.evaluate(element => element === document.activeElement), true, 'focus returns to the button');
      await revisar.click(); await ventana.waitFor();
    }
  });
  // El aviso ya estaba puesto por el primero cuando llega la fecha del segundo: al tocar
  // «Revisar» hay que enseñar los dos, no solo el que ya se sabía.
  for (const [name, viewport, theme] of [['open-screen-notice-left-until-the-second-date-mobile-light', { width: 375, height: 812 }, 'light'], ['open-screen-notice-left-until-the-second-date-desktop-dark', { width: 1280, height: 800 }, 'dark']]) {
    await runOpenScreen(name, async (page, api, revisar) => {
      api.estado = api.despues;
      await page.clock.fastForward(603_000); await revisar.waitFor();
      await page.clock.fastForward(3_600_000);
      api.estado = LOS_DOS; api.alAceptar = comoLaBase(LOS_DOS);
      await revisar.click();
      const ventana = page.getByRole('dialog', { name: 'Cambiaron los Términos y el Aviso de Privacidad', exact: true });
      await ventana.waitFor();
      assert.equal(await ventana.getByRole('link', { name: 'Aviso de Privacidad', exact: true }).getAttribute('href'), '/privacidad?version=90.2');
      assert.equal(await ventana.getByRole('link', { name: 'Términos y Condiciones', exact: true }).getAttribute('href'), '/terminos?version=90.1');
      for (const box of await ventana.getByRole('checkbox').all()) assert.equal(await box.isChecked(), false);
      await page.clock.runFor(300);
      await page.screenshot({ path: resolve(out, name + '-ventana.png') });
      await checkBoth(page);
      await ventana.getByRole('button', { name: 'Aceptar y continuar', exact: true }).click();
      await ventana.waitFor({ state: 'detached' });
      assert.deepEqual(api.aceptadas.map(({ terminosVersion, avisoVersion }) => `${terminosVersion} ${avisoVersion}`), ['90.1 90.2']);
    }, { ...DOS_FECHAS, viewport, theme });
  }
  // La ventana ya estaba abierta, con las casillas marcadas, cuando cambia el segundo: la base
  // rechaza la confirmación y la pantalla se pone al día sin perder lo escrito.
  await runOpenScreen('open-screen-documents-change-with-the-window-open', async (page, api, revisar) => {
    api.estado = api.despues;
    await page.clock.fastForward(603_000); await revisar.waitFor();
    await revisar.click(); await settle(page);
    const ventana = page.getByRole('dialog', { name: 'Cambiaron los Términos y Condiciones', exact: true });
    await ventana.waitFor(); await checkBoth(page);
    api.estado = LOS_DOS; api.alAceptar = comoLaBase(LOS_DOS);
    await ventana.getByRole('button', { name: 'Aceptar y continuar', exact: true }).click();
    const alerta = page.getByRole('alert').filter({ hasText: 'Los documentos volvieron a cambiar. Revisa los de hoy.' });
    await alerta.waitFor();
    // No pide recargar: eso borraría lo escrito.
    assert.equal(await page.getByRole('button', { name: 'Actualizar', exact: true }).count(), 0);
    assert.equal(await page.getByText('Los documentos cambiaron. Recarga y revisa las versiones actuales.', { exact: true }).count(), 0);
    const ventanaNueva = page.getByRole('dialog', { name: 'Cambiaron los Términos y el Aviso de Privacidad', exact: true });
    await ventanaNueva.waitFor();
    assert.equal(await ventanaNueva.getByRole('link', { name: 'Aviso de Privacidad', exact: true }).getAttribute('href'), '/privacidad?version=90.2');
    for (const box of await ventanaNueva.getByRole('checkbox').all()) assert.equal(await box.isChecked(), false);
    assert.equal(await ventanaNueva.getByRole('checkbox', { name: /Acepto los/ }).evaluate(element => element === document.activeElement), true, 'the focus goes to the first box, as when it opens');
    // La base sigue sin aceptarlo y, a la vez, no se puede leer cuáles son las de hoy: tampoco
    // ahí se pide recargar, y las casillas que ya se marcaron no se pierden.
    await checkBoth(page);
    api.estado = null; api.alAceptar = { error: 'Los documentos cambiaron. Recarga y revisa las versiones actuales.' };
    await ventanaNueva.getByRole('button', { name: 'Aceptar y continuar', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: 'No pudimos guardar tu confirmación. Intenta de nuevo.' }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Actualizar', exact: true }).count(), 0);
    for (const box of await ventanaNueva.getByRole('checkbox').all()) assert.equal(await box.isChecked(), true, 'stays checked: the form was not remounted');
    api.estado = LOS_DOS; api.alAceptar = comoLaBase(LOS_DOS);
    await ventanaNueva.getByRole('button', { name: 'Aceptar y continuar', exact: true }).click();
    await ventanaNueva.waitFor({ state: 'detached' });
    assert.deepEqual(api.aceptadas.map(({ terminosVersion, avisoVersion }) => `${terminosVersion} ${avisoVersion}`),
      [`90.1 ${api.antes.vigentes.aviso}`, '90.1 90.2', '90.1 90.2']);
  }, DOS_FECHAS);
  // Se confirmó en otra pestaña justo antes de tocar «Revisar»: el aviso se quita sin pedir nada.
  await runOpenScreen('open-screen-nothing-left-to-confirm-closes-quietly', async (page, api, revisar) => {
    api.estado = api.despues;
    await page.clock.fastForward(603_000); await revisar.waitFor();
    api.estado = { ...api.despues, cambiaron: [] };
    await revisar.click();
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    assert.equal(await revisar.count(), 0);
    await page.clock.runFor(50);
    assert.equal(await page.locator('textarea').evaluate(element => element === document.activeElement), true, 'focus returns to where the person was writing');
    assert.deepEqual(api.aceptadas, []);
  });
  await runOpenScreen('open-screen-two-documents-on-different-dates', async (page, api, revisar) => {
    api.estado = api.despues;
    await page.clock.fastForward(603_000); await revisar.waitFor();
    await revisar.click(); await checkBoth(page);
    await page.getByRole('button', { name: 'Aceptar y continuar', exact: true }).click();
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    api.estado = { ...api.despues, cambiaron: [] };
    await page.clock.fastForward(61_000); await settle(page);
    // An hour later the notice changes too, and only then is it asked for.
    api.estado = { vigentes: { terminos: '90.1', aviso: '90.2' }, cambiaron: ['aviso'] };
    for (let quarter = 0; quarter < 5; quarter++) { await page.clock.fastForward(900_000); await settle(page); }
    await revisar.waitFor();
    assert.equal(await page.getByRole('status').filter({ hasText: 'Cambió el Aviso de Privacidad' }).isVisible(), true);
  }, DOS_FECHAS);
  for (const [name, viewport, theme] of [['mobile-light-initial', { width: 375, height: 812 }, 'light'], ['desktop-dark-initial', { width: 1280, height: 800 }, 'dark']]) {
    await runCase(name, '', async page => {
      const boxes = page.getByRole('checkbox'); assert.equal(await boxes.count(), 2);
      for (const box of await boxes.all()) assert.equal(await box.isChecked(), false);
      assert.equal(await page.getByRole('button', { name: 'Aceptar y continuar', exact: true }).isDisabled(), true);
      assert.equal(await page.getByRole('button', { name: 'Omitir', exact: true }).count(), 0);
      const versions = await page.evaluate(() => window.__fixture.expectedVersions);
      for (const [name, ruta, version] of [['Términos y Condiciones', '/terminos', versions.terminos], ['Aviso de Privacidad', '/privacidad', versions.aviso]]) {
        const link = page.getByRole('link', { name, exact: true });
        // El texto que se abre es el de la versión que se acepta.
        assert.equal(await link.getAttribute('href'), `${ruta}?version=${version}`); assert.equal(await link.getAttribute('target'), '_blank');
        assert.equal(await page.getByText(`Versión ${version}`, { exact: true }).isVisible(), true);
        assert.equal(await link.evaluate(element => Boolean(element.compareDocumentPosition(document.querySelector('button[type="submit"]')) & Node.DOCUMENT_POSITION_FOLLOWING)), true);
      }
      assert.equal(await attemptCount(page), 0);
      const placement = await page.evaluate(() => {
        const main = document.querySelector('main'), area = main.getBoundingClientRect(), style = getComputedStyle(main);
        const column = main.firstElementChild.getBoundingClientRect();
        return { top: document.querySelector('h1').getBoundingClientRect().top, width: column.width,
          center: column.x + column.width / 2,
          usableCenter: (area.left + parseFloat(style.paddingLeft) + area.right - parseFloat(style.paddingRight)) / 2 };
      });
      assert(placement.top < 100, 'Heading must start at the top'); assert(placement.width <= 449, 'max-w-md column');
      assert(Math.abs(placement.center - placement.usableCenter) <= 1, 'column horizontally centered in available content area');
    }, { viewport, theme });
  }
  await runCase('two-separate-required-decisions', '', async page => {
    const terms = page.getByRole('checkbox', { name: /Acepto los/ }), notice = page.getByRole('checkbox', { name: /He leído el/ });
    const submit = page.getByRole('button', { name: 'Aceptar y continuar', exact: true });
    await terms.check(); assert.equal(await submit.isDisabled(), true);
    await page.locator('form').first().evaluate(form => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    assert.equal(await attemptCount(page), 0);
    await terms.uncheck(); await notice.check(); assert.equal(await submit.isDisabled(), true);
    await terms.check(); assert.equal(await submit.isEnabled(), true);
    await notice.uncheck(); assert.equal(await submit.isDisabled(), true); assert.equal(await attemptCount(page), 0);
  });
  await runCase('inflight-single-submit-safe-return', 'delay=500', async page => {
    await checkBoth(page);
    await page.locator('form').first().evaluate(form => { form.requestSubmit();form.requestSubmit();form.requestSubmit(); });
    await page.getByRole('button', { name: 'Guardando…', exact: true }).waitFor();
    assert.equal(await attemptCount(page), 1);
    assert.equal(await page.getByRole('checkbox').first().isDisabled(), true);
    assert.equal(new URL(page.url()).pathname, '/confirmar-cuenta', 'No navigation before ACK');
    await page.getByRole('heading', { name: 'Destino de prueba', exact: true }).waitFor();
    assert.equal(new URL(page.url()).pathname + new URL(page.url()).search, destination);
    const events = await trace(page), input = events.find(item => item.action === 'confirm').input;
    const versions = await page.evaluate(() => window.__fixture.expectedVersions);
    assert.deepEqual(input, { expectedUserId: '00000000-0000-4000-8000-000000000001', terminosVersion: versions.terminos, avisoVersion: versions.aviso, aceptaTerminos: true, acusaAviso: true });
    assert.equal(events.filter(item => item.action === 'confirm').length, 1);
    assert.equal(events.filter(item => item.action === 'replace').length, 1);
    assert.equal(events.filter(item => item.action === 'refresh').length, 1);
  });
  await runCase('error-preserves-context-and-can-retry', 'fail=1', async page => {
    await checkBoth(page); await page.getByRole('button', { name: 'Aceptar y continuar', exact: true }).click();
    await page.getByRole('alert').waitFor(); await assertContext(page);
    assert.equal(await page.getByRole('button', { name: 'Aceptar y continuar', exact: true }).isEnabled(), true);
    assert.equal((await trace(page)).filter(item => item.action === 'replace').length, 0);
    await page.getByRole('button', { name: 'Aceptar y continuar', exact: true }).click();
    await page.getByRole('heading', { name: 'Destino de prueba', exact: true }).waitFor();
    const inputs = (await trace(page)).filter(item => item.action === 'confirm').map(item => item.input);
    assert.equal(inputs.length, 2); assert.deepEqual(inputs[0], inputs[1]);
    assert.equal(await page.evaluate(() => window.__fixture.writes), 1);
  });
  await runCase('version-changed-at-click-does-not-claim-success', '', async page => {
    await checkBoth(page); await page.evaluate(() => { window.__fixture.terminosVersion = '999.0'; });
    await page.getByRole('button', { name: 'Aceptar y continuar', exact: true }).click();
    await page.getByText('Los documentos cambiaron. Recarga y revisa las versiones actuales.', { exact: true }).waitFor();
    await assertContext(page); assert.equal(await page.evaluate(() => window.__fixture.writes), 0);
    assert.equal((await trace(page)).filter(item => item.action === 'replace').length, 0);
  });
  await runCase('stale-catalog-hides-form-until-recovery', 'stale=1', async page => {
    await page.getByRole('alert').waitFor(); assert.equal(await page.getByRole('checkbox').count(), 0);
    assert.equal(await page.getByRole('button', { name: 'Aceptar y continuar', exact: true }).count(), 0);
    assert.equal(await page.getByRole('link', { name: 'Términos', exact: true }).getAttribute('href'), '/terminos');
    assert.equal(await page.getByRole('link', { name: 'Aviso de Privacidad', exact: true }).getAttribute('href'), '/privacidad');
    assert.equal(await page.getByRole('button', { name: 'Cerrar sesión', exact: true }).isEnabled(), true);
    assert.equal(await page.getByRole('link', { name: 'Eliminación de cuenta y privacidad', exact: true }).getAttribute('href'), '/eliminar-cuenta');
    await page.evaluate(() => { window.__fixture.terminosVersion = window.__fixture.expectedVersions.terminos; });
    await page.getByRole('link', { name: 'Reintentar', exact: true }).click();
    await page.getByRole('checkbox', { name: /Acepto los/ }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get('next'), destination);
    for (const box of await page.getByRole('checkbox').all()) assert.equal(await box.isChecked(), false);
    assert.equal(await attemptCount(page), 0);
  });
  await runCase('unknown-text-does-not-stop-an-account-in-use', 'stale=1&enUso=1', async page => {
    await page.getByRole('heading', { name: 'Destino de prueba', exact: true }).waitFor();
    assert.equal(new URL(page.url()).pathname + new URL(page.url()).search, destination);
    assert.equal(await attemptCount(page), 0); assert.equal(await page.evaluate(() => window.__fixture.writes), 0);
  });
  await runCase('timeout-with-unknown-commit-keeps-decision-and-retry', 'mode=timeout', async page => {
    await checkBoth(page); await page.getByRole('button', { name: 'Aceptar y continuar', exact: true }).click();
    await page.waitForFunction(() => window.__fixture.trace.some(item => item.action === 'confirm'));
    await page.clock.fastForward(20001);
    await page.getByRole('alert').waitFor(); await assertContext(page);
    assert.equal(await page.evaluate(() => window.__fixture.writes), 1);
    assert.equal(await page.getByRole('button', { name: 'Aceptar y continuar', exact: true }).isEnabled(), true);
    await page.evaluate(() => { window.__fixture.mode = 'success'; });
    await page.getByRole('button', { name: 'Aceptar y continuar', exact: true }).click();
    await page.clock.fastForward(1);
    await page.getByRole('heading', { name: 'Destino de prueba', exact: true }).waitFor();
    assert.equal(await attemptCount(page), 2); assert.equal(await page.evaluate(() => window.__fixture.writes), 1);
  }, { clock: true });
  await runCase('changed-account-rejects-old-form-without-navigation', '', async page => {
    await checkBoth(page); await page.evaluate(() => { window.__fixture.userId = '00000000-0000-4000-8000-000000000002'; });
    await page.getByRole('button', { name: 'Aceptar y continuar', exact: true }).click();
    await page.getByText('La cuenta cambió. Recarga antes de continuar.', { exact: true }).waitFor();
    await assertContext(page); assert.equal(await page.evaluate(() => window.__fixture.writes), 0);
  });
  await runCase('already-confirmed-skips-repeat-prompt', 'confirmed=1', async page => {
    await page.getByRole('heading', { name: 'Destino de prueba', exact: true }).waitFor();
    assert.equal(await page.getByRole('checkbox').count(), 0); assert.equal(await attemptCount(page), 0);
    assert.equal(new URL(page.url()).pathname + new URL(page.url()).search, destination);
  });
  await runCase('missing-auth-goes-to-login-with-safe-return', 'auth=none', async page => {
    await page.getByRole('heading', { name: 'Destino de prueba', exact: true }).waitFor();
    assert.equal(new URL(page.url()).pathname, '/login');
    assert.equal(new URL(page.url()).searchParams.get('next'), '/confirmar-cuenta?next=' + encodeURIComponent(destination));
    assert.equal(await attemptCount(page), 0);
  });
  await runCase('rpc-unavailable-keeps-legal-links-and-session-exit', 'rpcError=1', async page => {
    await page.getByRole('alert').waitFor(); assert.equal(await page.getByRole('checkbox').count(), 0);
    await page.evaluate(() => { window.__fixture.rpcError = false; });
    await page.getByRole('link', { name: 'Reintentar', exact: true }).click();
    await page.getByRole('checkbox', { name: /Acepto los/ }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Cerrar sesión', exact: true }).isEnabled(), true);
    assert.equal(new URL(page.url()).searchParams.get('next'), destination); assert.equal(await attemptCount(page), 0);
  });
} finally {
  await browser?.close(); server.close();
  await writeFile(resolve(out, 'results.json'), JSON.stringify({ scope: 'local real page/form with synthetic Auth/RPC/Server Actions/Next boundaries; no RSC/Auth/native device claims', results }, null, 2));
}
const failures = results.filter(result => !result.passed);
console.log(JSON.stringify({ scope: 'simulated local real-component UI', cases: results.length, passed: results.length - failures.length, failed: failures.length, failures: failures.map(({ name, error, pageErrors, external }) => ({ name, error, pageErrors, external })), out }, null, 2));
if (failures.length) process.exitCode = 1;
