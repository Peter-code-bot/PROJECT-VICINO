// El hilo REAL de WhatsApp y de Instagram con sus botones de borrar, en Chrome, a 375 y a
// 1280, en claro y en oscuro: que el menú se abra donde se ve, que se llegue a todo con el
// teclado y que la pregunta quepa. Lo que contesta el servidor es de mentira: que se borre
// de verdad es de scripts/test-borrar-en-las-redes-sql.ts.
//
//   pnpm exec tsx scripts/test-borrar-en-el-hilo-ui.mjs [carpeta de las capturas]
//
// Sin carpeta, las deja en apps/web/test-results/borrar-en-el-hilo.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { abrir } from './lib/navegador.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const web = resolve(root, 'apps/web');
const req = createRequire(resolve(web, 'package.json'));
const { build } = createRequire(createRequire(resolve(root, 'package.json')).resolve('tsx/package.json'))('esbuild');
const { chromium } = req('@playwright/test');
const tailwind = req('@tailwindcss/postcss');
const postcss = createRequire(req.resolve('@tailwindcss/postcss'))('postcss');
const out = resolve(process.argv[2] ?? resolve(web, 'test-results/borrar-en-el-hilo'));
await mkdir(out, { recursive: true });

const pedir = `const pedir=accion=>dato=>new Promise(contestar=>{window.pedidos.push([accion,dato]);window.contestar=contestar;});`;
const acciones = `${pedir}
    export const responderWhatsApp=pedir('responder');export const responderRedes=pedir('responder');
    export const marcarLeidaWhatsApp=async()=>({ok:true});export const marcarLeidaRedes=async()=>({ok:true});`;
const dobles = {
  'next/navigation': `
    const router={push:()=>{},replace:()=>{},refresh:()=>{},back:()=>{},prefetch:()=>{}};
    export const useRouter=()=>router;
    export const usePathname=()=>'/chat/whatsapp/una';
    export const useSearchParams=()=>new URLSearchParams();`,
  'next/link': `export default function Link({href,children,prefetch,scroll,replace,...p}){return <a {...p} href={href}>{children}</a>;}`,
  'next/image': `export default function Image({priority,fill,unoptimized,...p}){return <img {...p}/>;}`,
  '@sentry/nextjs': `export const getClient=()=>undefined;export const captureException=()=>{};export const captureMessage=()=>{};`,
  '@/lib/supabase/client': `export const createClient=()=>({});`,
  '@/lib/realtime/canales-gestionados': `export const canalesGestionados=()=>({registrar:()=>()=>{}});`,
  '@/components/layout/session-data-provider': `export const useSessionMutate=()=>()=>{};`,
  '../borrar-actions': `${pedir} export const borrarMensajeDeRed=pedir('mensaje');export const borrarConversacionDeRed=pedir('conversacion');`,
  './actions': acciones,
  '@/app/(marketplace)/chat/whatsapp/actions': acciones,
};

const paquete = await build({
  stdin: { resolveDir: web, loader: 'tsx', contents: `
    import {createRoot} from 'react-dom/client';
    import {flushSync} from 'react-dom';
    import {Toaster} from 'sonner';
    import {HiloWhatsApp} from './app/(marketplace)/chat/whatsapp/hilo-whatsapp';
    import {HiloRedes} from './app/(marketplace)/chat/redes/hilo-redes';
    import DeWhatsApp from './app/(marketplace)/chat/whatsapp/[id]/layout';
    import DeRedes from './app/(marketplace)/chat/redes/[id]/layout';
    const hace=minutos=>new Date(Date.now()-minutos*60000).toISOString();
    const mensaje=(id,direccion,texto,minutos,mas={})=>({id,direccion,tipo:'text',texto,estado:direccion==='entrante'?'recibido':'enviado',error_codigo:null,marca_tiempo:hace(minutos),editado_at:null,eliminado_at:null,...mas});
    const mensajes=()=>[
      mensaje('uno','entrante','Hola, buenas tardes. Vi lo de las conchas y quería saber si todavía tienen de vainilla y de chocolate para mañana temprano; somos doce personas y vamos a llegar como a las nueve. ¿Se puede pagar allá?',95),
      mensaje('dos','entrante','https://ejemplo.invalid/'+'a'.repeat(140),94),
      mensaje('tres','saliente','Sí, claro. Te las aparto desde hoy.',90,{estado:'leido'}),
      mensaje('cuatro','saliente','Abrimos a las 8:30',80,{estado:'entregado',editado_at:hace(79)}),
      mensaje('cinco','saliente','¿A nombre de quién?',70,{estado:'fallido',error_codigo:131047}),
      mensaje('seis','entrante',null,60,{eliminado_at:hace(59),tipo:'deleted'}),
      mensaje('siete','entrante',null,50,{tipo:'image'}),
      mensaje('ocho','saliente','¿A qué hora pasas?',10,{estado:'pendiente'}),
      mensaje('nueve','entrante','Ok',3),
      mensaje('diez','saliente','Va',0.2,{estado:'pendiente'}),
    ];
    const raiz=createRoot(document.getElementById('raiz'));
    let vez=0;
    window.pintar=(red,sePuedeBorrar=true)=>{
      window.pedidos=[];
      const datos={conversacionId:'una',nombre:'María Fernanda de los Ángeles Hernández Xicohténcatl',numero:red==='whatsapp'?'+52 222 000 0000':'Instagram · @maria.fernanda.de.los.angeles.hernandez',ultimoEntranteAt:hace(3),estadoCanal:'activo',mensajes:mensajes(),errorCarga:false,anterioresDesde:null,viendoAnteriores:false,porLeer:null,sePuedeBorrar};
      const Diseno=red==='whatsapp'?DeWhatsApp:DeRedes;
      flushSync(()=>raiz.render(<main key={++vez}><Diseno>{red==='whatsapp'?<HiloWhatsApp {...datos}/>:<HiloRedes red={red} {...datos}/>}</Diseno><Toaster position="bottom-center"/></main>));
    };
    window.lista=true;
  ` },
  bundle: true, write: false, format: 'esm', platform: 'browser', jsx: 'automatic',
  define: { 'process.env': '{}', 'process.env.NODE_ENV': '"production"', 'process.env.NEXT_PUBLIC_VICINO_BANDEJA_WHATSAPP': '"1"', 'process.env.NEXT_PUBLIC_VICINO_BANDEJA_META': '"1"' },
  alias: { '@vicino/shared': resolve(root, 'packages/shared/src/index.ts') },
  tsconfig: resolve(web, 'tsconfig.json'),
  plugins: [{ name: 'dobles', setup(b) {
    b.onResolve({ filter: /.*/ }, (a) => (Object.hasOwn(dobles, a.path) ? { path: a.path, namespace: 'doble' } : undefined));
    b.onLoad({ filter: /.*/, namespace: 'doble' }, (a) => ({ loader: 'tsx', resolveDir: web, contents: dobles[a.path] }));
  } }],
});
const archivoCss = resolve(web, 'app/globals.css');
const css = (await postcss([tailwind({ base: web })]).process(await readFile(archivoCss, 'utf8'), { from: archivoCss })).css;
// Arial mide lo mismo en Windows y en la máquina de la CI. Sin transiciones ni desplazamiento
// animado, lo que se mide es lo que queda.
const html = '<!doctype html><html lang="es" style="--font-inter:Arial;--font-outfit:Arial"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><link rel="stylesheet" href="/estilo.css"><style>*{transition:none!important;scroll-behavior:auto!important}</style><body><div id="raiz"></div><script type="module" src="/paquete.js"></script></body></html>';
const tipos = { '/paquete.js': ['text/javascript', paquete.outputFiles[0].text], '/estilo.css': ['text/css', css] };
const servidor = createServer((peticion, respuesta) => {
  const [tipo, cuerpo] = tipos[new URL(peticion.url, 'http://localhost').pathname] ?? ['text/html', html];
  respuesta.setHeader('Content-Type', `${tipo}; charset=utf-8`);
  respuesta.end(cuerpo);
});
await new Promise((listo) => servidor.listen(0, '127.0.0.1', listo));

const OPCIONES = 'Opciones de la conversación';
const NO_SE_PUDO = 'No se pudo borrar. Inténtalo de nuevo en un momento.';
const PREGUNTA = '[role=dialog]';
const boton = (pagina, name) => pagina.getByRole('button', { name, exact: true });
const enPregunta = (pagina, name) => pagina.locator(PREGUNTA).getByRole('button', { name, exact: true });
const pedidos = (pagina) => pagina.evaluate(() => window.pedidos);
const altura = (pagina) => pagina.evaluate(() => Math.round(scrollY));
/** El diálogo devuelve el foco un instante después de quitarse: se espera. */
const conFoco = (pagina, texto, caso) => pagina
  .waitForFunction((t) => (document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent) === t, texto, { timeout: 5_000 })
  .catch(() => assert.fail(`${caso}: el foco no está en «${texto}»`));
/** Entero dentro de la pantalla: Radix lo acomoda un instante después de pintarlo. */
const aLaVista = (pagina, selector, caso) => pagina
  .waitForFunction((s) => {
    const c = document.querySelector(s)?.getBoundingClientRect();
    return c && c.top >= 0 && c.left >= 0 && c.bottom <= innerHeight && c.right <= innerWidth;
  }, selector, { timeout: 5_000 })
  .catch(async () => assert.fail(`${caso}: no se ve entero, está en ${JSON.stringify(await pagina.locator(selector).boundingBox({ timeout: 1_000 }).catch(() => null))}`));

async function pintar(pagina, red = 'whatsapp', sePuedeBorrar = true) {
  await pagina.evaluate(([r, s]) => window.pintar(r, s), [red, sePuedeBorrar]);
  await pagina.getByRole('textbox').waitFor();
}

/** Abre el menú de la conversación, que tiene que verse, y ahí toca «Borrar conversación». */
async function preguntarPorLaConversacion(pagina, foto) {
  await boton(pagina, OPCIONES).click();
  await aLaVista(pagina, '[role=menuitem]', 'el menú');
  await aLaVista(pagina, `[aria-label="${OPCIONES}"]`, 'la cabecera, con el menú abierto');
  await foto?.('menu');
  const opcion = pagina.getByRole('menuitem', { name: 'Borrar conversación', exact: true });
  assert.ok((await opcion.boundingBox()).height >= 44, 'la opción del menú mide menos de 44 px');
  await opcion.click();
  await conFoco(pagina, 'Cancelar', 'al preguntar');
}

/** Lo que se mide del hilo ya pintado. Va al navegador: no usa nada de aquí fuera. */
function medirElHilo() {
  const lienzo = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
  const rgb = (color) => { lienzo.fillStyle = color; lienzo.fillRect(0, 0, 1, 1); return [...lienzo.getImageData(0, 0, 1, 1).data].slice(0, 3); };
  const luz = (color) => {
    const [r, g, b] = color.map((x) => (x / 255 <= 0.04045 ? x / 255 / 12.92 : ((x / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const botones = [...document.querySelectorAll('button[aria-label="Borrar mensaje"]')];
  const fondo = rgb(getComputedStyle(document.body).backgroundColor);
  const { color, opacity } = getComputedStyle(botones[0]);
  const tinta = rgb(color).map((x, i) => x * opacity + fondo[i] * (1 - opacity));
  const [clara, oscura] = [luz(tinta), luz(fondo)].sort((a, b) => b - a);
  const tapados = [];
  // Bajando con Tab se arrima a la caja; subiendo con Mayús+Tab, a la cabecera.
  for (const desde of [0, document.documentElement.scrollHeight]) {
    for (const cada of botones) {
      window.scrollTo(0, desde);
      cada.focus();
      const { top, bottom } = cada.getBoundingClientRect();
      const [cabecera, caja] = [document.querySelector('main .sticky.top-0'), document.querySelector('main form')].map((e) => e.getBoundingClientRect());
      if (top < cabecera.bottom || bottom > caja.top) tapados.push(cada.getAttribute('aria-describedby'));
    }
  }
  document.activeElement.blur();
  return {
    sobra: document.documentElement.scrollWidth - innerWidth,
    chicos: botones.filter((b) => b.offsetWidth < 44 || b.offsetHeight < 44).length,
    cuantos: botones.length, contraste: (clara + 0.05) / (oscura + 0.05), tapados,
  };
}

const casos = {
  async 'cada mensaje lleva su botón, y con el teclado no lo tapan ni la cabecera ni la caja'({ pagina, foto }) {
    for (const red of ['whatsapp', 'instagram']) {
      await pintar(pagina, red);
      const { sobra, chicos, cuantos, contraste, tapados } = await pagina.evaluate(medirElHilo);
      assert.ok(sobra <= 1, `${red}: se desplaza ${sobra} px de lado`);
      // Son diez: sin botón, el que ya se eliminó y el que se está enviando.
      assert.deepEqual([cuantos, chicos], [8, 0], red);
      assert.ok(contraste >= 3, `${red}: el botón no se distingue del fondo (${contraste.toFixed(2)})`);
      assert.deepEqual(tapados, [], `${red}: botones tapados`);
      await foto(`hilo-${red}`);
    }
  },
  async 'con el teclado, la caja de respuesta está a un paso'({ pagina }) {
    await pintar(pagina);
    for (const cada of ['Volver a tus mensajes', OPCIONES, 'Ir a la respuesta']) {
      await pagina.keyboard.press('Tab');
      await conFoco(pagina, cada, 'con Tab');
    }
    await aLaVista(pagina, 'a[href="#respuesta-whatsapp"]', 'el atajo');
    await pagina.keyboard.press('Enter');
    await pagina.waitForFunction(() => document.activeElement?.matches('textarea'), null, { timeout: 5_000 }).catch(() => assert.fail('el atajo no lleva a la caja'));
  },
  async 'el menú se abre donde se ve, con el hilo hasta abajo; cancelar no borra ni lo mueve'({ pagina, foto, movil }) {
    await pintar(pagina);
    const estaba = await altura(pagina);
    assert.ok(!movil || estaba > 100, 'el hilo no abrió en lo último');
    await preguntarPorLaConversacion(pagina, foto);
    await aLaVista(pagina, PREGUNTA, 'la pregunta');
    await foto('pregunta-conversacion');
    // El menú, al cerrarse, devuelve el foco a su botón: la pregunta no lo deja salir.
    await conFoco(pagina, 'Cancelar', 'ya cerrado el menú');
    await pagina.keyboard.press('Escape');
    await pagina.locator(PREGUNTA).waitFor({ state: 'detached' });
    await conFoco(pagina, OPCIONES, 'al cancelar');
    assert.deepEqual([await altura(pagina), await pedidos(pagina)], [estaba, []]);
  },
  async 'la pregunta de un mensaje enseña renglones enteros, y cabe con la letra al doble'({ pagina, foto }) {
    await pintar(pagina);
    await boton(pagina, 'Borrar mensaje').first().click();
    await conFoco(pagina, 'Cancelar', 'al preguntar');
    const renglones = await pagina.locator(`${PREGUNTA} .line-clamp-3`).evaluate((e) => e.clientHeight / parseFloat(getComputedStyle(e).lineHeight));
    assert.ok(Math.abs(renglones - 3) < 0.1, `se ven ${renglones} renglones`);
    await foto('pregunta-mensaje');
    await pagina.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
    await aLaVista(pagina, PREGUNTA, 'la pregunta, al doble');
    for (const cual of ['Borrar', 'Cancelar']) {
      await enPregunta(pagina, cual).scrollIntoViewIfNeeded();
      const { x, y, width, height } = await enPregunta(pagina, cual).boundingBox();
      const pantalla = pagina.viewportSize();
      assert.ok(x >= 0 && y >= 0 && x + width <= pantalla.width && y + height <= pantalla.height, `al doble no se llega a «${cual}»`);
    }
  },
  async 'mientras se borra no se cierra, y ya borrado el foco pasa a su hueco'({ pagina, foto }) {
    await pintar(pagina);
    await boton(pagina, 'Borrar mensaje').first().click();
    await enPregunta(pagina, 'Borrar').click();
    assert.deepEqual(await pedidos(pagina), [['mensaje', { red: 'whatsapp', conversacionId: 'una', mensajeId: 'uno' }]]);
    await pagina.keyboard.press('Escape');
    assert.ok(await pagina.locator(PREGUNTA).isVisible(), 'se cerró sin saber si se borró');
    await pagina.evaluate(() => window.contestar({ ok: true }));
    await pagina.getByText('Mensaje borrado.', { exact: true }).waitFor();
    await pagina.waitForFunction(() => document.activeElement?.matches('li') && !document.activeElement.querySelector('button'), null, { timeout: 5_000 })
      .catch(() => assert.fail('el foco no pasa al hueco del mensaje'));
    await foto('borrado');
  },
  async 'si no se pudo, lo dice y todo se queda donde estaba'({ pagina, foto }) {
    await pintar(pagina);
    const estaba = await altura(pagina);
    await preguntarPorLaConversacion(pagina);
    await enPregunta(pagina, 'Borrar').click();
    await pagina.waitForFunction(() => window.pedidos.length === 1);
    await pagina.evaluate((error) => window.contestar({ error }), NO_SE_PUDO);
    await pagina.getByText(NO_SE_PUDO, { exact: true }).waitFor();
    await conFoco(pagina, OPCIONES, 'tras el fallo');
    assert.equal(await altura(pagina), estaba);
    await foto('no-se-pudo');
  },
  async 'mientras la base no sepa borrar, no sale ningún botón de borrar'({ pagina }) {
    for (const red of ['whatsapp', 'instagram']) {
      await pintar(pagina, red, false);
      assert.equal(await boton(pagina, 'Borrar mensaje').count() + await boton(pagina, OPCIONES).count(), 0, red);
    }
  },
};

const navegador = await abrir(chromium);
let fallos = 0;
await Promise.all([
  { nombre: 'movil', width: 375, height: 812, colorScheme: 'light' },
  { nombre: 'movil-oscuro', width: 375, height: 812, colorScheme: 'dark' },
  { nombre: 'escritorio', width: 1280, height: 800, colorScheme: 'light' },
  { nombre: 'escritorio-oscuro', width: 1280, height: 800, colorScheme: 'dark' },
].map(async ({ nombre, width, height, colorScheme }) => {
  const movil = width < 1024;
  const pagina = await navegador.newPage({ viewport: { width, height }, colorScheme, hasTouch: movil });
  const errores = [];
  pagina.on('pageerror', (error) => errores.push(error.message));
  if (movil) {
    const cdp = await pagina.context().newCDPSession(pagina);
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 47, bottom: 34 } });
  }
  await pagina.goto(`http://127.0.0.1:${servidor.address().port}`);
  await pagina.waitForFunction(() => window.lista);
  await pagina.evaluate((oscuro) => document.documentElement.classList.toggle('dark', oscuro), colorScheme === 'dark');
  const foto = (caso) => pagina.screenshot({ path: resolve(out, `${nombre}-${caso}.png`), animations: 'disabled' });
  for (const [i, [caso, recorrer]] of Object.entries(casos).entries()) {
    try {
      await recorrer({ pagina, foto, movil });
      assert.deepEqual(errores, []);
      console.log(`✔ [${nombre}] ${caso}`);
    } catch (error) {
      fallos += 1;
      await foto(`fallo-${i}`);
      console.error(`✖ [${nombre}] ${caso}\n  ${error.message}`);
    } finally {
      errores.length = 0;
      await pagina.evaluate(() => { document.documentElement.style.fontSize = ''; });
    }
  }
}));
await navegador.close();
servidor.close();
console.log(fallos ? `\n${fallos} en rojo` : '\nTodo bien');
process.exitCode = fallos ? 1 : 0;
