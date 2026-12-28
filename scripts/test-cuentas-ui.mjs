// Real account UI + Supabase SDK + the JS bridge shipped in CromoNativo.swift.
// Auth HTTP responses, Next navigation, telemetry and image delivery are local
// boundaries. This does NOT validate UIKit, native push, OAuth or production Auth.
// node scripts/test-cuentas-ui.mjs [--regression]
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { abrir, motores } from './lib/navegador.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const web = resolve(root, 'apps/web');
const req = createRequire(resolve(web, 'package.json'));
const rootReq = createRequire(resolve(root, 'package.json'));
const { build } = createRequire(rootReq.resolve('tsx/package.json'))('esbuild');
const { chromium, webkit, expect } = req('@playwright/test');
const postcss = createRequire(req.resolve('@tailwindcss/postcss'))('postcss');
const tailwind = req('@tailwindcss/postcss');
const regression = process.argv.includes('--regression');
const filterName = process.env.CUENTAS_UI_FILTER?.replace(/[^a-z0-9-]/gi, '-');
const out = resolve(web, 'test-results/cuentas-ui', regression ? 'before' : filterName ? `stability-${filterName}` : 'after');
await mkdir(out, { recursive: true });
const swift = await readFile(resolve(web, 'ios/App/App/CromoNativo.swift'), 'utf8');
const bridge = swift.match(/private static let puenteJS = #"""\r?\n([\s\S]*?)\r?\n\s*"""#/)[1];
const sessions = Array.from({ length: 6 }, (_, index) => {
  const user = { id: randomUUID(), aud: 'authenticated', role: 'authenticated', email: `qa${index + 1}@example.test`,
    app_metadata: { provider: 'email', providers: ['email'] }, user_metadata: { full_name: `Persona ${index + 1}` },
    created_at: new Date().toISOString() };
  const expires_at = Math.floor(Date.now() / 1000) + 3600;
  const access_token = [Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url'),
    Buffer.from(JSON.stringify({ sub: user.id, exp: expires_at, session_id: randomUUID(), role: user.role })).toString('base64url'),
    randomBytes(32).toString('base64url')].join('.');
  return { user, access_token, refresh_token: randomBytes(32).toString('base64url'), token_type: 'bearer', expires_in: 3600, expires_at };
});
const key = randomBytes(32).toString('base64url');
let bundle, css;
const html = '<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><link rel="stylesheet" href="/style.css"><body class="bg-background text-foreground"><div id="root"></div><script src="/bundle.js"></script></body></html>';
const server = createServer((request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname;
  response.setHeader('Content-Type', path === '/bundle.js' ? 'text/javascript; charset=utf-8' : path === '/style.css' ? 'text/css' : 'text/html; charset=utf-8');
  response.end(path === '/bundle.js' ? bundle : path === '/style.css' ? css : html);
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const base = `http://localhost:${server.address().port}`;
const navigation = `
function move(href,kind){window.__events.push({kind,href});history[kind==='push'?'pushState':'replaceState']({},'',href);void window.__render();}
export function useRouter(){return {push:href=>move(href,'push'),replace:href=>move(href,'replace'),refresh:()=>{window.__events.push({kind:'refresh'});void window.__render();}};}
export function usePathname(){return location.pathname;}
export function useSearchParams(){return new URLSearchParams(location.search);}
`;
// Next runs these on the server.
const serverActions = `
export const olvidarDesvios=async()=>{};
export const signInWithPassword=async()=>{window.__events.push({kind:'signin'});return new Promise(done=>{window.__answerSignIn=done;});};
export const reenviarCodigo=async()=>({ok:true});
export const verificarCodigo=async()=>({ok:false});
export const rememberCampaign=async()=>{};
export const claimCampaign=async()=>{};
`;
const entry = `
import {createRoot} from 'react-dom/client';
import {ThemeProvider} from 'next-themes';
import {Toaster} from 'sonner';
import {AccountMenuDrawer} from './components/profile/account-menu-drawer';
import {AvisoAgregandoCuenta} from './components/cuentas/aviso-agregando-cuenta';
import {RegistroCuentaActiva} from './components/cuentas/registro-cuenta-activa';
import {SalirDeTodasSection} from './components/cuentas/salir-de-todas-section';
import {CuentasGuardadasSection} from './components/cuentas/cuentas-guardadas-section';
import {LogoutSection} from './app/(marketplace)/configuracion/logout-section';
import {LoginForm} from './app/(auth)/login/login-form';
import {CuentasEnBarra} from './components/layout/cuentas-en-barra';
import {useLogout} from './hooks/use-logout';
import {createClient} from './lib/supabase/client';
import {guardarCuenta,leerCuentas} from './lib/cuentas/boveda';
window.__events=[];window.__nativeMessages=[];window.__mode='ok';
window.__sessions=${JSON.stringify(sessions)};
const client=createClient();window.__client=client;window.__read=leerCuentas;
const count=Number(new URLSearchParams(location.search).get('count')||2);
const long=new URLSearchParams(location.search).has('long'),sidebar=new URLSearchParams(location.search).has('sidebar');
function data(s){const wide=long&&s===window.__sessions[1];return {userId:s.user.id,email:wide?'una.direccion.de.correo.larguisima@example.test':s.user.email,nombre:wide?'Persona 2 con un nombre larguísimo que no cabe en la fila':s.user.user_metadata.full_name,username:'qa'+(window.__sessions.indexOf(s)+1),foto:null,accessToken:s.access_token,refreshToken:s.refresh_token};}
const omitActive=new URLSearchParams(location.search).has('omitActive');
for(const s of window.__sessions.slice(omitActive?1:0,omitActive?count+1:count))guardarCuenta(data(s));
const app=createRoot(document.getElementById('root'));
function Logout(){const logout=useLogout(window.__sessions[0].user.id);return <button onClick={()=>void logout()}>Cerrar sesión de prueba</button>;}
window.__render=async()=>{
 const {data:{session}}=await client.auth.getSession();
 const current=session&&window.__sessions.find(s=>s.user.id===session.user.id);
 const account=current&&data(current);
 app.render(<ThemeProvider attribute="class" defaultTheme="light"><Toaster/>
 {location.pathname==='/login'?(location.search.includes('agregar=1')?<main><h1>Acceso de prueba</h1><AvisoAgregandoCuenta/></main>:
 <main className="flex min-h-screen items-center justify-center bg-auth-page-bg px-4 py-12"><div className="w-full max-w-sm rounded-3xl bg-auth-card p-8 shadow-xl"><h1 className="mb-8 text-center text-2xl font-bold">VICINO</h1><LoginForm/></div></main>):
 <>{account&&sidebar&&<aside className="shell-barra-lateral fixed left-0 top-0 h-screen w-64 flex-col p-3"><CuentasEnBarra userId={account.userId}/></aside>}<header>{account&&<AccountMenuDrawer userId={account.userId} userName={account.nombre} username={account.username} userIsVendedor trigger={<button aria-label="Menú de cuenta">Menú de cuenta</button>}/>}</header>
 <main style={{minHeight:'150vh'}} className="mx-auto max-w-lg space-y-6 px-4 py-8"><h1>{location.pathname==='/configuracion'?'Configuración':account?.nombre||'Sin sesión'}</h1>{account&&<>{location.pathname==='/configuracion'&&<><CuentasGuardadasSection userId={account.userId}/><h2 id="sesion-configuracion-titulo" tabIndex={-1}>Sesión</h2><LogoutSection userId={account.userId}/><SalirDeTodasSection userId={account.userId}/></>}<RegistroCuentaActiva key={account.userId} cuenta={account} renderId={account.userId}/></>}</main></>}
 </ThemeProvider>);
};
await client.auth.setSession({access_token:window.__sessions[0].access_token,refresh_token:window.__sessions[0].refresh_token});
await window.__render();window.__ready=true;
`;
try {
  const result = await build({ stdin: { contents: entry, loader: 'tsx', resolveDir: web }, bundle: true, write: false,
    format: 'esm', platform: 'browser', jsx: 'automatic', target: 'es2022',
    define: { 'process.env.NODE_ENV': '"production"', 'process.env.NEXT_PUBLIC_SUPABASE_URL': JSON.stringify(base), 'process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY': JSON.stringify(key) },
    alias: { '@': web, '@vicino/shared': resolve(root, 'packages/shared/src/index.ts') },
    plugins: [{ name: 'local-framework-boundaries', setup(b) {
      b.onResolve({ filter: /^(next\/link|next\/navigation|next\/image|@sentry\/nextjs|@\/lib\/observability\/reportar)$/ }, a => ({ path: a.path, namespace: 'boundary' }));
      b.onResolve({ filter: /(^|\/)(actions|acciones)$/ }, a => a.importer.includes('node_modules') ? undefined : { path: 'server-actions', namespace: 'boundary' });
      b.onLoad({ filter: /.*/, namespace: 'boundary' }, a => ({ loader: 'tsx', resolveDir: web, contents:
        a.path === 'server-actions' ? serverActions : a.path === 'next/navigation' ? navigation : a.path === '@sentry/nextjs' ? 'export function captureException(){window.__events.push({kind:"telemetry"});}' :
        a.path === '@/lib/observability/reportar' ? 'export function reportarError(){window.__events.push({kind:"telemetry"});} export function reportarMensaje(){window.__events.push({kind:"telemetry"});}' :
        a.path === 'next/image' ? 'export default function Image(props){return <img {...props}/>;}' :
        'export function useLinkStatus(){return {pending:false};} export default function Link({href,children,prefetch,onNavigate,...props}){return <a {...props} href={href} onClick={event=>{props.onClick?.(event);if(!event.defaultPrevented){event.preventDefault();window.__events.push({kind:"link",href});history.pushState({},"",href);void window.__render();}}}>{children}</a>;}'
      }));
    } }] });
  bundle = result.outputFiles[0].text;
  // Top-level await is intentional in the fixture; serve it as a module.
  const cssFile = resolve(web, 'app/globals.css');
  css = (await postcss([tailwind({ base: web })]).process(await readFile(cssFile, 'utf8'), { from: cssFile })).css;
} catch (error) { server.close(); throw error; }
const moduleHtml = html.replace('<script src=', '<script type="module" src=');
server.removeAllListeners('request');
server.on('request', (request, response) => {
  const path = new URL(request.url, base).pathname;
  response.setHeader('Content-Type', path === '/bundle.js' ? 'text/javascript; charset=utf-8' : path === '/style.css' ? 'text/css' : 'text/html; charset=utf-8');
  response.end(path === '/bundle.js' ? bundle : path === '/style.css' ? css : moduleHtml);
});
const results = [];
let browser;
async function run(name, engine, fn, options = {}) {
  if (process.env.CUENTAS_UI_FILTER && !name.includes(process.env.CUENTAS_UI_FILTER)) return;
  const context = await browser.newContext({ viewport: options.viewport || { width: 375, height: 812 }, hasTouch: true });
  const page = await context.newPage();
  const failures = [], api = [];
  page.on('pageerror', e => failures.push(e.message));
  const revoked = new Set();
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== base) return route.abort();
    const token = request.headers().authorization?.replace(/^Bearer /, '');
    const session = sessions.find(s => s.access_token === token);
    if (url.pathname.startsWith('/auth/v1/')) {
      const mode = await page.evaluate(() => window.__mode || 'ok');
      api.push({ method: request.method(), path: url.pathname, user: session?.user.id, scope: url.searchParams.get('scope') });
      if (mode === 'offline' && session?.user.id === sessions[1].user.id) return route.abort();
      if (url.pathname.endsWith('/logout')) {
        if ((mode === 'logout-failure' && session?.user.id === sessions[1].user.id) || (mode === 'active-logout-failure' && session?.user.id === sessions[0].user.id)) return route.fulfill({ status: 503, json: { message: 'Controlled network failure' } });
        if (mode === 'pending-logout') await page.waitForFunction(() => window.__releaseLogout, { }, { timeout: 10000 });
        if (session) revoked.add(session.user.id);
        return route.fulfill({ status: 204, body: '' });
      }
      if (url.pathname.endsWith('/user')) {
        if (mode === 'pending-user') await page.waitForFunction(() => window.__releaseUser, { }, { timeout: 10000 });
        if (!session || revoked.has(session.user.id) || (mode === 'expired' && session.user.id === sessions[1].user.id))
          return route.fulfill({ status: 403, json: { code: 'session_not_found', message: 'Controlled session not found' } });
        return route.fulfill({ status: 200, json: session.user });
      }
      if (url.pathname.endsWith('/token')) {
        const body = request.postDataJSON();
        const s = sessions.find(s => s.refresh_token === body.refresh_token);
        if (!s || revoked.has(s.user.id) || mode === 'expired') return route.fulfill({ status: 400, json: { code: 'refresh_token_not_found', message: 'Controlled refresh token not found' } });
        return route.fulfill({ status: 200, json: s });
      }
      throw new Error('Unexpected Auth HTTP endpoint: ' + url.pathname);
    }
    if (url.pathname.startsWith('/rest/v1/profiles')) { api.push({ method: request.method(), path: url.pathname, user: session?.user.id }); return route.fulfill({ status: 204, body: '' }); }
    return route.continue();
  });
  let result = { name, engine, viewport: options.viewport || { width: 375, height: 812 } };
  try {
    await page.goto(base + '/?count=' + (options.count || 2) + (options.omitActive ? '&omitActive=1' : '') + (options.long ? '&long=1' : '') + (options.sidebar ? '&sidebar=1' : ''));
    await page.waitForFunction(() => window.__ready);
    await expect(page.getByRole('heading', { name: 'Persona 1', exact: true })).toBeVisible();
    await page.evaluate(theme => document.documentElement.classList.toggle('dark', theme === 'dark'), options.theme);
    await fn(page, api);
    assert.deepEqual(failures, [], 'No browser exceptions');
    result.passed = true; console.log('PASS ' + engine + ' ' + name);
  } catch (error) { result.passed = false; result.error = error.message; console.log('FAIL ' + engine + ' ' + name + ': ' + error.message); }
  result.api = api;
  await page.screenshot({ path: resolve(out, engine + '-' + name + '.png') }).catch(() => {});
  await context.close(); results.push(result);
}
async function nativeMenu(page) {
  await page.evaluate(() => { window.webkit = { messageHandlers: { vicinoCromo: { postMessage(text) { window.__nativeMessages.push(JSON.parse(text)); } } } }; });
  await page.addScriptTag({ content: bridge });
  await page.evaluate(() => window.__vicinoCromo.cabecera(0));
  await page.waitForFunction(() => window.__nativeMessages.some(m => m.menu));
  return page.evaluate(() => window.__nativeMessages.find(m => m.menu).menu);
}
async function openSettings(page) {
  await page.getByRole('button', { name: 'Menú de cuenta', exact: true }).click();
  await page.getByRole('link', { name: 'Configuración', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Configuración', exact: true })).toBeVisible();
  return page.getByRole('region', { name: 'Cuentas guardadas en este dispositivo', exact: true });
}
const logouts = api => api.filter(r => r.path.endsWith('/logout')).map(r => [r.user, r.scope]);
/** The proxy drops the cookie when Auth cannot renew it, and the screen stays painted. */
async function dropCookie(page) {
  await page.evaluate(() => { for (const pair of document.cookie.split('; ')) if (pair.startsWith('sb-')) document.cookie = pair.split('=')[0] + '=; Max-Age=0; Path=/'; });
}
async function openLogin(page) {
  await dropCookie(page);
  await page.evaluate(() => { history.pushState({}, '', '/login'); return window.__render(); });
  const list = page.getByRole('list', { name: 'Cuentas guardadas en este dispositivo', exact: true });
  await expect(list).toBeVisible();
  return list;
}
async function openWeb(page) {
  await page.getByRole('button', { name: 'Menú de cuenta', exact: true }).click();
  await page.getByRole('button', { name: /^Cuentas:/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Cuentas', exact: true });
  await expect(sheet).toBeVisible();
  return sheet;
}
try {
  for (const [engine, launcher] of motores({ chromium, webkit })) {
    browser = await abrir(launcher);
    await run('native-profile-data', engine, async page => {
      const menu = await nativeMenu(page);
      assert.equal(menu.perfil.nombre, 'Persona 1', 'Native profile must keep name');
      assert.equal(menu.perfil.usuario, '@qa1', 'Native profile must keep username');
    });
    await run('native-selector-visible', engine, async page => {
      await nativeMenu(page);
      await page.evaluate(() => window.__vicinoCromo.menuIr('/perfil'));
      await expect(page.getByRole('dialog', { name: 'Cuentas', exact: true })).toBeVisible({ timeout: 3000 });
      await expect(page.getByRole('button', { name: 'Agregar cuenta', exact: true })).toBeVisible();
      assert.equal(await page.locator('[data-cromo-menu]').count(), 0, 'Dismissed native menu cannot leave hidden web drawer');
      await page.getByRole('dialog', { name: 'Cuentas', exact: true }).getByRole('button', { name: 'Cerrar', exact: true }).last().click();
      await expect(page.getByRole('dialog', { name: 'Cuentas', exact: true })).toBeHidden();
      await expect.poll(() => page.evaluate(() => document.body.style.overflow)).toBe('');
    });
    if (!regression) {
      await run('native-profile-link', engine, async page => {
        const menu = await nativeMenu(page);
        const profile = menu.secciones.flatMap(s => s.opciones).find(o => o.titulo === 'Mi perfil');
        assert.ok(profile, 'Native menu keeps Mi perfil');
        await page.evaluate(href => window.__vicinoCromo.menuIr(href), profile.href);
        await expect(page).toHaveURL(/\/perfil(?:\?|$)/);
        await expect(page.getByRole('dialog', { name: 'Cuentas', exact: true })).toHaveCount(0);
      });
      await run('native-add-cancel', engine, async page => {
        await nativeMenu(page);
        await page.evaluate(() => window.__vicinoCromo.menuIr('/perfil'));
        const sheet = page.getByRole('dialog', { name: 'Cuentas', exact: true });
        await expect(sheet).toBeVisible();
        await sheet.getByRole('button', { name: 'Agregar cuenta', exact: true }).click();
        await expect(page.getByText('Estás agregando otra cuenta.', { exact: true })).toBeVisible();
        await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
        await expect(page.getByRole('heading', { name: 'Persona 1', exact: true })).toBeVisible();
        await expect.poll(() => page.evaluate(() => document.body.style.overflow)).toBe('');
      });
      await run('native-switch', engine, async page => {
        await nativeMenu(page);
        await page.evaluate(() => window.__vicinoCromo.menuIr('/perfil'));
        const sheet = page.getByRole('dialog', { name: 'Cuentas', exact: true });
        await expect(sheet).toBeVisible();
        await sheet.getByRole('button', { name: 'Cambiar a Persona 2', exact: true }).click();
        await expect(page.getByRole('heading', { name: 'Persona 2', exact: true })).toBeVisible();
        await expect(page.locator('[data-sonner-toast][data-type="success"]')).toHaveCount(0);
        assert.equal(await page.locator('[data-cromo-menu]').count(), 0);
        await expect.poll(() => page.evaluate(() => document.body.style.overflow)).toBe('');
      });
      await run('keyboard-space-and-focus', engine, async page => {
        await page.getByRole('button', { name: 'Menú de cuenta', exact: true }).click();
        const trigger = page.getByRole('button', { name: /^Cuentas:/ });
        await trigger.focus(); await trigger.press('Space');
        const sheet = page.getByRole('dialog', { name: 'Cuentas', exact: true });
        await expect(sheet).toBeVisible();
        await expect(sheet.getByRole('button', { name: 'Cerrar', exact: true }).last()).toBeFocused();
        await page.keyboard.press('Escape'); await expect(sheet).toBeHidden();
        await expect(trigger).toBeFocused();
      });
      for (const theme of ['light', 'dark']) for (const viewport of [{ width: 375, height: 812 }, { width: 390, height: 844 }, { width: 768, height: 1024 }, { width: 1280, height: 800 }]) {
        await run('web-open-close-' + theme + '-' + viewport.width, engine, async page => {
          const sheet = await openWeb(page);
          await expect(sheet.getByRole('button', { name: /^Cuenta activa: Persona 1/ })).toHaveAttribute('aria-current', 'true');
          const box = await sheet.boundingBox(); assert.ok(box.x >= 0 && box.x + box.width <= viewport.width + 1);
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
          await page.keyboard.press('Escape'); await expect(sheet).toBeHidden();
          await expect(page.getByRole('button', { name: 'Cerrar menú', exact: true })).toBeVisible();
          assert.equal(await page.evaluate(() => document.body.style.overflow), 'hidden');
          await page.keyboard.press('Escape');
          await expect.poll(() => page.evaluate(() => document.body.style.overflow)).toBe('');
        }, { theme, viewport });
      }
      for (const theme of ['light', 'dark']) for (const viewport of [{width:375,height:812},{width:390,height:844},{width:768,height:1024},{width:1280,height:800}]) {
        await run('settings-layout-' + theme + '-' + viewport.width, engine, async page => {
          const settings=await openSettings(page);
          await expect(settings.getByText('Cuenta activa', {exact:true})).toBeVisible();
          await expect(settings.getByRole('button', {name:'Quitar Persona 1 de este dispositivo',exact:true})).toHaveCount(0);
          await settings.getByRole('button', {name:'Quitar Persona 2 de este dispositivo',exact:true}).click();
          const dialog=page.getByRole('dialog', {name:'¿Quitar Persona 2?',exact:true});
          await expect(dialog).toBeVisible();
          const box=await dialog.boundingBox(); assert.ok(box.x>=0&&box.x+box.width<=viewport.width+1);
          assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
          await expect(dialog.getByRole('button', {name:'Cancelar',exact:true})).toBeFocused();
        },{theme,viewport});
      }
      await run('add-and-cancel', engine, async (page, api) => {
        const sheet = await openWeb(page); await sheet.getByRole('button', { name: 'Agregar cuenta', exact: true }).click();
        await expect(page).toHaveURL(/\/login\?next=%2Fperfil&agregar=1/);
        await expect(page.getByText('Estás agregando otra cuenta.', { exact: true })).toBeVisible();
        assert.ok((await page.context().cookies()).some(c => c.name === 'vicino_agregando_cuenta'));
        assert.equal(api.some(r => r.path.endsWith('/logout')), false, 'Adding cannot log out current account');
        await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
        await expect(page).toHaveURL(/\/perfil$/);
        await expect(page.getByRole('heading', { name: 'Persona 1', exact: true })).toBeVisible();
        assert.equal((await page.context().cookies()).some(c => c.name === 'vicino_agregando_cuenta'), false);
      });
      await run('switch-and-return', engine, async page => {
        let sheet = await openWeb(page); await sheet.getByRole('button', { name: 'Cambiar a Persona 2', exact: true }).click();
        await expect(page.getByRole('heading', { name: 'Persona 2', exact: true })).toBeVisible();
        await expect(page.locator('[data-sonner-toast][data-type="success"]')).toHaveCount(0);
        await expect(page).toHaveURL(/\/perfil$/); sheet = await openWeb(page);
        await expect(sheet.getByRole('button', { name: /^Cuenta activa: Persona 2/ })).toHaveAttribute('aria-current', 'true');
        await sheet.getByRole('button', { name: 'Cambiar a Persona 1', exact: true }).click();
        await expect(page.getByRole('heading', { name: 'Persona 1', exact: true })).toBeVisible();
        await expect(page.locator('[data-sonner-toast][data-type="success"]')).toHaveCount(0);
        assert.equal(await page.evaluate(() => window.__events.some(e => e.href?.includes('/login'))), false);
      });
      await run('selector-safe-actions', engine, async (page, api) => {
        const sheet = await openWeb(page);
        await expect(sheet.getByRole('button', { name: /Quitar|Salir de todas/ })).toHaveCount(0);
        await expect(sheet.getByRole('link', { name: /Gestionar cuentas/ })).toHaveCount(0);
        await page.screenshot({path:resolve(out,engine+'-selector-clean.png')});
        await page.keyboard.press('Escape'); await expect(sheet).toBeHidden();
        assert.equal(api.some(r => r.path.endsWith('/logout')), false);
      });
      await run('remove-one-session', engine, async (page, api) => {
        const settings = await openSettings(page);
        const trigger = settings.getByRole('button', { name: 'Quitar Persona 2 de este dispositivo', exact: true });
        await trigger.click();
        let dialog = page.getByRole('dialog', { name: '¿Quitar Persona 2?', exact: true });
        await expect(dialog.getByRole('button', { name: 'Cancelar', exact: true })).toBeFocused();
        assert.equal(api.some(r => r.path.endsWith('/logout')), false);
        await dialog.getByRole('button', { name: 'Cancelar', exact: true }).click();
        await expect(dialog).toBeHidden(); await expect(trigger).toBeFocused();
        await trigger.click(); await expect(dialog).toBeVisible(); await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden(); await expect(trigger).toBeFocused();
        assert.equal(api.some(r => r.path.endsWith('/logout')), false);
        await trigger.click(); await dialog.getByRole('button', { name: 'Quitar', exact: true }).click();
        await expect(trigger).toHaveCount(0);
        await expect(settings.getByRole('heading')).toBeFocused();
        assert.deepEqual(api.filter(r => r.path.endsWith('/logout')).map(r => [r.user, r.scope]), [[sessions[1].user.id, 'local']]);
        await expect(settings.getByText('Cuenta activa', { exact: true })).toBeVisible();
        assert.equal(await page.evaluate(async () => (await window.__client.auth.getSession()).data.session.user.id), sessions[0].user.id);
      });
      await run('pending-confirmation', engine, async (page, api) => {
        const settings = await openSettings(page);
        await settings.getByRole('button', { name: 'Quitar Persona 2 de este dispositivo', exact: true }).click();
        await page.evaluate(() => { window.__mode='pending-logout'; window.__releaseLogout=false; });
        const dialog = page.getByRole('dialog', { name: '¿Quitar Persona 2?', exact: true });
        await dialog.getByRole('button', { name: 'Quitar', exact: true }).click();
        await expect.poll(() => api.filter(r => r.path.endsWith('/logout')).length).toBe(1);
        await expect(dialog.getByRole('button', { name: 'Cancelar', exact: true })).toBeDisabled();
        await page.keyboard.press('Escape'); await expect(dialog).toBeVisible();
        await expect(dialog.getByRole('button', { name: 'Cerrar', exact: true })).toHaveCount(0);
        await page.evaluate(() => { window.__releaseLogout=true; });
        await expect(dialog).toBeHidden();
        await expect(settings.getByText('Persona 2', { exact: true })).toHaveCount(0);
      });
      await run('remove-network-failure', engine, async (page, api) => {
        const settings = await openSettings(page);
        await settings.getByRole('button', { name: 'Quitar Persona 2 de este dispositivo', exact: true }).click();
        await page.evaluate(() => { window.__mode = 'logout-failure'; });
        const dialog = page.getByRole('dialog', { name: '¿Quitar Persona 2?', exact: true });
        await dialog.getByRole('button', { name: 'Quitar', exact: true }).click();
        await expect(dialog.getByRole('alert')).toContainText('No se pudo quitar');
        assert.equal(await page.evaluate(() => window.__read().length), 2);
        assert.equal(api.some(r => r.path.endsWith('/logout') && r.user === sessions[0].user.id), false);
        await page.keyboard.press('Escape'); await expect(dialog).toBeHidden();
      });
      await run('logout-active-switch-silent', engine, async (page, api) => {
        await openSettings(page);
        await page.getByRole('button', {name:'Cerrar sesión',exact:true}).click();
        await page.getByRole('button', {name:'Sí, pasar a Persona 2',exact:true}).click();
        await expect(page.getByRole('heading', {name:'Persona 2',exact:true})).toBeVisible();
        await expect(page.locator('[data-sonner-toast][data-type="success"]')).toHaveCount(0);
        await expect(page).toHaveURL(/\/perfil$/);
        assert.equal(await page.evaluate(()=>window.__read().some(c=>c.userId===window.__sessions[0].user.id)),false);
        assert.deepEqual(api.filter(r=>r.path.endsWith('/logout')).map(r=>[r.user,r.scope]),[[sessions[0].user.id,'global']]);
      });
      await run('logout-every-account', engine, async (page, api) => {
        await openSettings(page);
        const trigger = page.getByRole('button', { name: 'Salir de todas las cuentas', exact: true });
        await trigger.click();
        const dialog = page.getByRole('dialog', { name: '¿Salir de todas las cuentas?', exact: true });
        await expect(dialog).toContainText('otros dispositivos');
        await expect(dialog.getByRole('button', { name: 'Cancelar', exact: true })).toBeFocused();
        await dialog.getByRole('button', { name: 'Cancelar', exact: true }).click();
        await expect(dialog).toBeHidden(); await expect(trigger).toBeFocused();
        await trigger.click(); await expect(dialog).toBeVisible(); await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden(); await expect(trigger).toBeFocused();
        assert.equal(api.some(r => r.path.endsWith('/logout')), false);
        await trigger.click(); await dialog.getByRole('button', { name: 'Confirmar salir de todas las cuentas', exact: true }).click();
        await expect(page).toHaveURL(/\/login$/);
        assert.equal(await page.evaluate(() => window.__read().length), 0);
        assert.deepEqual(api.filter(r => r.path.endsWith('/logout')).map(r => [r.user, r.scope]), [[sessions[1].user.id, 'local'], [sessions[0].user.id, 'global']]);
      });
      await run('double-tap-never-confirms', engine, async (page, api) => {
        await openSettings(page);
        const trigger = page.getByRole('button', { name: 'Salir de todas las cuentas', exact: true });
        const dialog = page.getByRole('dialog', { name: '¿Salir de todas las cuentas?', exact: true });
        const confirm = dialog.getByRole('button', { name: 'Confirmar salir de todas las cuentas', exact: true });
        const middle = async locator => { const box = await locator.boundingBox(); return [box.x + box.width / 2, box.y + box.height / 2]; };
        await trigger.click(); await expect(dialog).toBeVisible();
        const red = await middle(confirm);
        await dialog.getByRole('button', { name: 'Cancelar', exact: true }).click(); await expect(dialog).toBeHidden();
        for (const gap of [80, 200, 350]) {
          await trigger.scrollIntoViewIfNeeded();
          const start = await middle(trigger);
          await page.touchscreen.tap(...start); await page.waitForTimeout(gap); await page.touchscreen.tap(...red);
          await page.waitForTimeout(250);
          assert.equal(api.some(r => r.path.endsWith('/logout')), false, 'confirmed ' + gap + ' ms after opening');
          await expect(dialog).toBeVisible();
          await dialog.getByRole('button', { name: 'Cancelar', exact: true }).click(); await expect(dialog).toBeHidden();
        }
        // Read first, then a tap in the same place does confirm.
        await page.touchscreen.tap(...await middle(trigger)); await expect(confirm).toBeEnabled();
        await page.touchscreen.tap(...red);
        await expect(page).toHaveURL(/\/login$/);
      });
      await run('logout-partial-failure', engine, async (page, api) => {
        await openSettings(page);
        await page.getByRole('button', { name: 'Salir de todas las cuentas', exact: true }).click();
        await page.evaluate(() => { window.__mode = 'logout-failure'; });
        await page.getByRole('button', { name: 'Confirmar salir de todas las cuentas', exact: true }).click();
        await expect(page.getByText(/No se pudo salir de Persona 2/)).toBeVisible();
        assert.deepEqual((await page.evaluate(() => window.__read().map(c => c.userId))).sort(), [sessions[0].user.id,sessions[1].user.id].sort());
        assert.equal(api.some(r => r.path.endsWith('/logout') && r.user === sessions[0].user.id), false);
        await page.keyboard.press('Escape');
      }, { count: 3 });
      await run('active-logout-failure-focus', engine, async page => {
        await openSettings(page);
        await page.getByRole('button', {name:'Salir de todas las cuentas',exact:true}).click();
        await page.evaluate(()=>{window.__mode='active-logout-failure';});
        const dialog=page.getByRole('dialog', {name:'¿Salir de todas las cuentas?',exact:true});
        await dialog.getByRole('button', {name:'Confirmar salir de todas las cuentas',exact:true}).click();
        await expect(page.getByText(/No se pudo cerrar tu sesión/)).toBeVisible();
        // The account being closed is off the list even so: its mirror puts it back on the next refresh.
        assert.equal(await page.evaluate(()=>window.__read().length),0);
        await dialog.getByRole('button', {name:'Cancelar',exact:true}).click();
        await expect(dialog).toBeHidden();
        await expect(page.getByRole('heading', {name:'Sesión',exact:true})).toBeFocused();
      });
      await run('logout-without-cookie', engine, async (page, api) => {
        await openSettings(page); await dropCookie(page);
        await page.getByRole('button', {name:'Cerrar sesión',exact:true}).click();
        await page.getByRole('button', {name:'Sí, pasar a Persona 2',exact:true}).click();
        await expect(page.getByRole('heading', {name:'Persona 2',exact:true})).toBeVisible();
        assert.equal(await page.evaluate(()=>window.__read().some(c=>c.userId===window.__sessions[0].user.id)),false);
        assert.deepEqual(logouts(api),[[sessions[0].user.id,'global']]);
      });
      await run('logout-without-cookie-nor-auth', engine, async (page, api) => {
        await openSettings(page); await dropCookie(page);
        await page.evaluate(()=>{window.__mode='active-logout-failure';});
        await page.getByRole('button', {name:'Cerrar sesión',exact:true}).click();
        await page.getByRole('button', {name:'Sí, cerrar sesión',exact:true}).click();
        await expect(page).toHaveURL(/\/login$/);
        await expect(page.getByText(/^Saliste en este dispositivo, pero no pudimos cerrar/)).toBeVisible();
        await expect(page.getByRole('button', {name:'Iniciar sesión',exact:true})).toBeEnabled();
        await expect(page.getByRole('button', {name:/^Continuar como/})).toHaveCount(0);
        assert.equal(await page.evaluate(()=>window.__read().length),0);
      }, { count: 1 });
      for (const theme of ['light', 'dark']) for (const viewport of [{width:375,height:812},{width:1024,height:768},{width:1280,height:800}]) {
        await run('login-list-' + theme + '-' + viewport.width, engine, async page => {
          const buttons = (await openLogin(page)).getByRole('button');
          await expect(buttons).toHaveCount(4);
          for (const button of await buttons.all()) {
            const box = await button.boundingBox();
            assert.ok(box.height >= 44 && box.width >= 44 && box.x >= 0 && box.x + box.width <= viewport.width, JSON.stringify(box));
          }
          assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
        }, { theme, viewport, long: true });
        if (viewport.width >= 1024) await run('sidebar-accounts-' + theme + '-' + viewport.width, engine, async page => {
          await page.getByRole('button', {name:'Cuentas',exact:true}).click();
          const sheet = page.getByRole('dialog', {name:'Cuentas',exact:true});
          await expect(sheet).toBeVisible();
          await expect.poll(async () => { const box = await sheet.boundingBox(); return box.x > viewport.width / 2 && box.x + box.width <= viewport.width; }).toBe(true);
          await page.screenshot({path:resolve(out,engine+'-sidebar-open-'+theme+'-'+viewport.width+'.png')});
          await sheet.getByRole('button', {name:'Cambiar a Persona 2',exact:true}).click();
          await expect(page.getByRole('heading', {name:'Persona 2',exact:true})).toBeVisible();
        }, { theme, viewport, sidebar: true });
      }
      await run('login-remove', engine, async (page, api) => {
        const list = await openLogin(page);
        const remove = name => list.getByRole('button', {name:'Quitar ' + name + ' de este dispositivo',exact:true});
        await remove('Persona 1').click();
        const dialog = page.getByRole('dialog', {name:'¿Quitar Persona 1?',exact:true});
        await expect(dialog.getByRole('button', {name:'Cancelar',exact:true})).toBeFocused();
        await page.screenshot({path:resolve(out,engine+'-login-remove-dialog.png')});
        await page.keyboard.press('Escape'); await expect(dialog).toBeHidden(); await expect(remove('Persona 1')).toBeFocused();
        assert.deepEqual(logouts(api),[]);
        await remove('Persona 1').click();
        await dialog.getByRole('button', {name:'Quitar',exact:true}).click();
        await expect(remove('Persona 1')).toHaveCount(0);
        await expect(page.getByText('Continuar como', {exact:true})).toBeFocused();
        await remove('Persona 2').click();
        await page.getByRole('dialog', {name:'¿Quitar Persona 2?',exact:true}).getByRole('button', {name:'Quitar',exact:true}).click();
        await expect(list).toHaveCount(0);
        await expect(page.getByLabel('Email', {exact:true})).toBeFocused();
        assert.deepEqual(logouts(api),[[sessions[0].user.id,'local'],[sessions[1].user.id,'local']]);
        assert.equal(await page.evaluate(async () => (await window.__client.auth.getSession()).data.session),null);
        assert.equal(await page.evaluate(() => window.__events.some(e => e.kind === 'signin')),false);
      });
      await run('login-one-entry-at-a-time', engine, async page => {
        const list = await openLogin(page);
        const other = list.getByRole('button', {name:'Continuar como Persona 2',exact:true});
        await page.getByLabel('Email', {exact:true}).fill('otra@example.test');
        await page.getByLabel('Contraseña', {exact:true}).fill('synthetic');
        await page.getByRole('button', {name:'Iniciar sesión',exact:true}).click();
        await expect(other).toBeDisabled();
        await page.evaluate(() => window.__answerSignIn({ error: 'Invalid login credentials' }));
        await expect(page.getByRole('alert')).toContainText('incorrectos');
        await expect(other).toBeEnabled();
        await page.evaluate(() => { window.__events.length = 0; window.__mode = 'pending-user'; });
        await other.click();
        for (const name of ['Iniciar sesión','Google','Continuar con Apple']) await expect(page.getByRole('button', {name,exact:true})).toBeDisabled();
        await page.getByLabel('Contraseña', {exact:true}).press('Enter');
        assert.equal(await page.evaluate(() => window.__events.some(e => e.kind === 'signin')),false);
        await page.evaluate(() => { window.__releaseUser = true; });
        await expect(page.getByRole('heading', {name:'Persona 2',exact:true})).toBeVisible();
      });
      await run('limit-five', engine, async page => {
        const sheet = await openWeb(page); await sheet.getByRole('button', { name: 'Agregar cuenta', exact: true }).click();
        await expect(sheet.getByRole('alert')).toContainText('Configuración');
        assert.equal(await page.evaluate(() => window.__read().length), 5);
        await sheet.getByRole('link', { name: 'Gestionar cuentas en Configuración', exact: true }).click();
        await expect(page).toHaveURL(/\/configuracion#cuentas-guardadas$/);
        await expect.poll(() => page.evaluate(() => document.body.style.overflow)).toBe('');
        const settings = page.getByRole('region', { name: 'Cuentas guardadas en este dispositivo' });
        await settings.getByRole('button', { name: 'Quitar Persona 2 de este dispositivo', exact: true }).click();
        await page.getByRole('dialog', { name: '¿Quitar Persona 2?', exact: true }).getByRole('button', { name: 'Quitar', exact: true }).click();
        await expect(settings.getByText('Persona 2', { exact: true })).toHaveCount(0);
        const again = await openWeb(page); await again.getByRole('button', { name: 'Agregar cuenta', exact: true }).click();
        await expect(page).toHaveURL(/\/login\?.*agregar=1/);
        await page.evaluate(async () => { const s=window.__sessions[5]; await window.__client.auth.setSession({access_token:s.access_token,refresh_token:s.refresh_token}); history.pushState({},'', '/perfil'); await window.__render(); });
        await expect(page.getByRole('heading', { name: 'Persona 6', exact: true })).toBeVisible();
        await expect.poll(() => page.evaluate(() => window.__read().length)).toBe(5);
      }, { count: 5 });
      await run('active-without-room', engine, async page => {
        const sheet = await openWeb(page);
        await expect(sheet).toContainText('Tu cuenta actual no cabe');
        await expect(sheet.getByRole('link', { name: 'Gestionar cuentas en Configuración', exact: true })).toBeVisible();
        await expect(sheet.getByRole('button', { name: /Quitar|Salir de todas/ })).toHaveCount(0);
        assert.equal(await page.evaluate(() => window.__read().length), 5);
      }, { count: 5, omitActive: true });
      await run('invalid-target-preserves-current', engine, async page => {
        const sheet = await openWeb(page); await page.evaluate(() => { window.__mode = 'expired'; });
        await sheet.getByRole('button', { name: 'Cambiar a Persona 2', exact: true }).click();
        await expect(sheet.getByRole('alert')).toBeVisible();
        await expect(page.getByRole('heading', { name: 'Persona 1', exact: true })).toBeVisible();
        assert.equal(await page.evaluate(async () => (await window.__client.auth.getSession()).data.session.user.id), sessions[0].user.id);
      });
    }
    await browser.close(); browser = null;
  }
} finally {
  await browser?.close(); server.closeAllConnections(); await new Promise(done => server.close(done));
  await writeFile(resolve(out, 'results.json'), JSON.stringify({ scope: 'Local real UI + SDK + shipped iOS JS bridge; HTTP/framework boundaries controlled; no native device or production Auth', results }, null, 2));
}
const passed = results.filter(r => r.passed).length;
console.log(`Cuentas UI: ${passed}/${results.length} passed; no skipped cases`);
process.exitCode = passed === results.length ? 0 : 1;
