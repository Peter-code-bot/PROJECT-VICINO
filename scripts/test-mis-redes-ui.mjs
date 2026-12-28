// La página REAL «Mis redes» y su entrada en Configuración, en Chrome: todos los
// estados de las tres redes y la pregunta con la que se confirma una cuenta, a 375 y
// a 1280, en claro y en oscuro. Sesión, rutas y lo que contesta el servidor son de
// mentira.
// No comprueba ninguna conexión de verdad: eso es de scripts/test-viaje-de-redes.ts.
//
//   pnpm exec tsx scripts/test-mis-redes-ui.mjs [carpeta de las capturas]
//
// Sin carpeta, las deja en apps/web/test-results/mis-redes.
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
const out = resolve(process.argv[2] ?? resolve(web, 'test-results/mis-redes'));
await mkdir(out, { recursive: true });

const dobles = {
  'next/navigation': `
    const router={push:()=>{},replace:()=>{},refresh:()=>{}};
    export const useRouter=()=>router;
    export const usePathname=()=>location.pathname;
    export const useSearchParams=()=>new URLSearchParams(location.search);
    export function redirect(href){throw new Error('redirect '+href);}
    export function notFound(){throw new Error('404');}`,
  'next/image': `export default function Image({priority,fill,unoptimized,...p}){return <img {...p}/>;}`,
  'next/link': `export default function Link({href,children,prefetch,...p}){return <a {...p} href={href}>{children}</a>;}`,
  '@sentry/nextjs': `export const getClient=()=>undefined;export const captureException=()=>{};export const captureMessage=()=>{};`,
  '@/lib/supabase/server': `
    const perfil={data:{es_vendedor:true,nombre:'Ana',seller_type:'business',nombre_negocio:'Panadería de Ejemplo de San Andrés Cholula'},error:null};
    const leer=()=>Object.assign(Promise.resolve(perfil),{throwOnError:()=>Promise.resolve(perfil)});
    const sinCuentas=()=>Promise.resolve({data:[],error:null});
    export const createClient=async()=>({
      auth:{getUser:async()=>({data:{user:{id:'ana',email:'ana@correo-de-prueba.example'}}})},
      from:()=>({select:()=>({eq:()=>({maybeSingle:leer,throwOnError:sinCuentas})})}),
      rpc:async()=>({data:true,error:null}),
    });`,
  'server-only': `export {};`,
  './actions': `
    const pedir=accion=>(...datos)=>new Promise(contestar=>{window.pedidos.push([accion,...datos]);window.contestar=contestar;});
    export const empezarConexion=pedir('empezar');
    export const verConexion=pedir('ver');
    export const confirmarConexion=pedir('confirmar');
    export const comprobarConexion=pedir('comprobar');
    export const desconectarConexion=pedir('desconectar');
    export const quitarConexion=pedir('quitar');`,
  '@/lib/supabase/client': `export const createClient=()=>({auth:{}});`,
  '@/lib/pagos/flag': `export const pagosHabilitado=()=>true;`,
  '@/hooks/use-logout': `export const useLogout=()=>async()=>({});`,
  '@/lib/auth/native-oauth': `export const signInWithGoogle=async()=>({});export const signInWithApple=async()=>({});`,
};

const paquete = await build({
  stdin: { resolveDir: web, loader: 'tsx', contents: `
    import {cloneElement} from 'react';
    import {createRoot} from 'react-dom/client';
    import {flushSync} from 'react-dom';
    import ConfiguracionPage from './app/(marketplace)/configuracion/page';
    import MisRedesPage from './app/(marketplace)/(redes)/vender/redes/page';
    import {ESTADOS_DE_CONEXION,REDES_CONECTABLES} from './lib/redes/estados-de-conexion';
    const CUENTAS={instagram:'@panaderia.de.ejemplo.cholula',messenger:'Panadería de Ejemplo de San Andrés Cholula',whatsapp:'+52 222 000 0000'};
    const PERMISOS={falta_permiso:['ver_cuenta']};
    const raiz=createRoot(document.getElementById('raiz'));
    let vez=0;
    const pintar=contenido=>{window.scrollTo(0,0);flushSync(()=>raiz.render(<main key={++vez} className="shell-relleno-inferior">{contenido}</main>));};
    const pedir=accion=>(...datos)=>new Promise(contestar=>{window.pedidos.push([accion,...datos]);window.contestar=contestar;});
    const acciones={conectar:pedir('conectar'),comprobar:pedir('comprobar'),desconectar:pedir('desconectar'),quitar:pedir('quitar')};
    window.estados=ESTADOS_DE_CONEXION;
    window.conexion=(red,estado)=>({red,estado,cuenta:estado==='no_conectado'?null:CUENTAS[red],permisos:PERMISOS[estado]??['ver_cuenta','mensajes'],...(estado==='no_conectado'?{}:{seBorra:true}),...(['no_conectado','en_pausa'].includes(estado)?{}:{paraQuitar:'la-de-'+red}),...(estado==='desconectado'?{siguenHasta:'23 de septiembre de 2027'}:{})});
    window.configuracion=async()=>pintar(await ConfiguracionPage({searchParams:Promise.resolve({})}));
    window.hoy=async()=>{window.pedidos=[];pintar(await MisRedesPage());};
    // Se carga con el comprobante en la dirección. Así no avisa a la pantalla del caso anterior.
    window.volver=async comprobante=>{history.replaceState(null,'','#conexion='+comprobante);await window.hoy();};
    // La misma página, con las tres redes en ese estado.
    window.conEstado=async (estado,avisos={},sePuedeConectar=true)=>{
      window.pedidos=[];
      const pagina=await MisRedesPage();
      const [cabecera,lista]=pagina.props.children;
      const redes=REDES_CONECTABLES.map(red=>({...window.conexion(red,estado),aviso:avisos[red]}));
      pintar(cloneElement(pagina,{},cabecera,cloneElement(lista,{redes,acciones,sePuedeConectar})));
    };
    window.lista=true;
  ` },
  bundle: true, write: false, format: 'esm', platform: 'browser', jsx: 'automatic',
  define: { 'process.env': '{}', 'process.env.NODE_ENV': '"production"', 'process.env.NEXT_PUBLIC_VICINO_CONECTAR_REDES': '"1"' },
  alias: { '@vicino/shared': resolve(root, 'packages/shared/src/index.ts') },
  tsconfig: resolve(web, 'tsconfig.json'),
  plugins: [{ name: 'dobles', setup(b) {
    b.onResolve({ filter: /.*/ }, (a) => (Object.hasOwn(dobles, a.path) ? { path: a.path, namespace: 'doble' } : undefined));
    b.onLoad({ filter: /.*/, namespace: 'doble' }, (a) => ({ loader: 'tsx', resolveDir: web, contents: dobles[a.path] }));
  } }],
});
const archivoCss = resolve(web, 'app/globals.css');
const css = (await postcss([tailwind({ base: web })]).process(await readFile(archivoCss, 'utf8'), { from: archivoCss })).css;
// Sin compilar no hay Inter ni Outfit: Arial mide lo mismo en Windows y en la máquina de
// la CI. Sin transiciones ni desplazamiento animado, lo que se mide y se retrata es lo que
// queda, no un paso intermedio.
const html = '<!doctype html><html lang="es" style="--font-inter:Arial;--font-outfit:Arial"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><link rel="stylesheet" href="/estilo.css"><style>*{transition:none!important;scroll-behavior:auto!important}</style><body class="font-sans antialiased bg-background text-foreground"><div id="raiz"></div><script type="module" src="/paquete.js"></script></body></html>';
const tipos = { '/paquete.js': ['text/javascript', paquete.outputFiles[0].text], '/estilo.css': ['text/css', css] };
const servidor = createServer((peticion, respuesta) => {
  const [tipo, cuerpo] = tipos[new URL(peticion.url, 'http://localhost').pathname] ?? ['text/html', html];
  respuesta.setHeader('Content-Type', `${tipo}; charset=utf-8`);
  respuesta.end(cuerpo);
});
await new Promise((listo) => servidor.listen(0, '127.0.0.1', listo));
const base = `http://127.0.0.1:${servidor.address().port}`;

const LISTA = 'main ul';
/** La que confirma qué cuenta se conecta a qué tienda. */
const POR_CONFIRMAR = 'main section';
const PREGUNTA = '[role=dialog]';
/** La raya de inicio del teléfono de prueba tapa lo de más abajo. La barra de navegación no sale en /vender. */
const ZONA_SEGURA = 34;
const esMovil = (width) => width < 1024;
/** Hasta dónde se ve la pantalla. */
const finDeLaPantalla = (pagina) => {
  const { width, height } = pagina.viewportSize();
  return height - (esMovil(width) ? ZONA_SEGURA : 0);
};

/** Lo que se mide de la lista, o de la pregunta, ya pintada. Va al navegador: no usa nada de aquí fuera. */
function medir(donde) {
  const raiz = document.querySelector(donde);
  const fila = (elemento) => (raiz.matches('ul') ? [...raiz.children].find((li) => li.contains(elemento)) : raiz);
  const hueco = (caja) => {
    const [{ left, right, top, bottom }, estilo] = [caja.getBoundingClientRect(), getComputedStyle(caja)];
    const seDesplaza = estilo.overflowY === 'auto';
    return {
      izquierda: left + parseFloat(estilo.paddingLeft), derecha: right - parseFloat(estilo.paddingRight),
      arriba: seDesplaza ? -Infinity : top, abajo: seDesplaza ? Infinity : bottom,
    };
  };
  const cortados = [];
  const textos = document.createTreeWalker(raiz, NodeFilter.SHOW_TEXT);
  while (textos.nextNode()) {
    const { parentElement: padre } = textos.currentNode;
    if (padre.closest('.sr-only')) continue;
    const { izquierda, derecha, arriba, abajo } = hueco(padre.closest('a, button, [role=alert]') ?? fila(padre));
    const renglones = document.createRange();
    renglones.selectNodeContents(textos.currentNode);
    for (const r of renglones.getClientRects()) {
      if (r.left < izquierda - 1 || r.right > derecha + 1 || r.top < arriba || r.bottom > abajo) cortados.push(textos.currentNode.data);
    }
  }
  return {
    sobra: Math.max(document.documentElement.scrollWidth - innerWidth, raiz.scrollWidth - raiz.clientWidth),
    cortados,
    controles: [...raiz.querySelectorAll('a, button')].map((control) => {
      const [caja, { izquierda, derecha }] = [control.getBoundingClientRect(), hueco(fila(control))];
      return { nombre: control.textContent, alto: Math.round(caja.height * 10) / 10, falta: Math.abs(derecha - izquierda - caja.width) };
    }),
  };
}

/** Dónde acaba el último control, con la página hasta el fondo. */
function ultimoAlFondo() {
  window.scrollTo(0, document.documentElement.scrollHeight);
  return [...document.querySelectorAll('main ul a, main ul button')].at(-1).getBoundingClientRect().bottom;
}

const boton = (pagina, name) => pagina.getByRole('button', { name, exact: true });
/** El diálogo devuelve el foco un instante después de quitarse: se espera, no se lee una sola vez. */
const conFoco = (pagina, texto, caso = 'el foco') => pagina
  .waitForFunction((t) => document.activeElement?.textContent === t, texto, { timeout: 5_000 })
  .catch(async () => assert.fail(`${caso}: no está en «${texto}», sino en «${await pagina.evaluate(() => document.activeElement?.textContent.slice(0, 60))}»`));
/** El aviso sale debajo de su red y entero a la vista, aunque sea la última. */
async function avisoALaVista(pagina, red) {
  const alerta = pagina.getByRole('alert');
  await alerta.waitFor({ timeout: 5_000 }).catch(() => assert.fail(`no sale el aviso de ${red}`));
  assert.equal(await pagina.getByRole('listitem').filter({ has: alerta }).getByRole('heading').textContent(), red);
  await pagina.waitForFunction((tope) => document.querySelector('[role=alert]').getBoundingClientRect().bottom <= tope, finDeLaPantalla(pagina), { timeout: 5_000 })
    .catch(() => assert.fail(`el aviso de ${red} no se ve entero`));
  return alerta.textContent();
}
const contestar = (pagina, respuesta) => pagina.evaluate((r) => window.contestar(r), respuesta);
/** Vuelve de Meta y el servidor contesta qué cuentas se compartieron. */
async function volverCon(pagina, red, cuentas) {
  await pagina.evaluate(() => window.volver('comprobante-de-prueba'));
  await pagina.getByRole('status').filter({ hasText: 'Buscando lo que compartiste…' }).waitFor();
  await pagina.waitForFunction(() => window.pedidos.length > 0);
  assert.deepEqual(await pagina.evaluate(() => window.pedidos), [['ver', 'comprobante-de-prueba']]);
  assert.equal(new URL(pagina.url()).hash, '', 'el comprobante se quedó en la barra');
  await contestar(pagina, { red, cuentas });
  await pagina.locator(POR_CONFIRMAR).waitFor();
}
const contestarCon = (pagina, red, estado) => pagina.evaluate(([r, e]) => window.contestar({ conexion: window.conexion(r, e) }), [red, estado]);

async function seVeBien(pagina, caso, donde = LISTA) {
  const { sobra, cortados, controles } = await pagina.evaluate(medir, donde);
  assert.ok(sobra <= 1, `${caso}: se desplaza ${sobra} px de lado`);
  assert.deepEqual(cortados, [], `${caso}: texto cortado`);
  assert.ok(controles.length >= (donde === LISTA ? 3 : 2), `${caso}: falta algún botón`);
  // En una pantalla ancha, los dos botones de la pregunta van uno junto al otro.
  const aTodoLoAncho = donde === LISTA || pagina.viewportSize().width < 640;
  for (const { nombre, alto, falta } of controles) {
    assert.ok(alto >= 48, `${caso}: «${nombre}» mide ${alto} px de alto`);
    assert.ok(!aTodoLoAncho || falta <= 1, `${caso}: a «${nombre}» le faltan ${falta} px para ocupar todo el ancho`);
  }
}

/** Hace lo que pide `mirar` con la letra al doble: en el navegador crece todo lo que va en rem; en Android, solo la letra. */
async function conLetraAlDoble(pagina, donde, mirar) {
  await pagina.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  await mirar('doble');
  await pagina.evaluate((d) => {
    document.documentElement.style.fontSize = '';
    const medidas = [...document.querySelectorAll(`${d}, ${d} *`)].map((e) => [e, parseFloat(getComputedStyle(e).fontSize)]);
    for (const [e, medida] of medidas) e.style.fontSize = `${medida * 2}px`;
  }, donde);
  await mirar('letra-doble');
  await pagina.evaluate((d) => { for (const e of document.querySelectorAll(`${d}, ${d} *`)) e.style.fontSize = ''; }, donde);
}

const pantallas = [
  { nombre: 'movil', width: 375, height: 812, colorScheme: 'light' },
  { nombre: 'movil-oscuro', width: 375, height: 812, colorScheme: 'dark' },
  { nombre: 'escritorio', width: 1280, height: 800, colorScheme: 'light' },
  { nombre: 'escritorio-oscuro', width: 1280, height: 800, colorScheme: 'dark' },
];

const casos = {
  async 'la entrada en Configuración lleva a la página'({ pagina, foto }) {
    await pagina.evaluate(() => window.configuracion());
    assert.equal(await pagina.getByRole('link', { name: 'Mis redes', exact: true }).getAttribute('href'), '/vender/redes');
    await foto('configuracion');
  },
  async 'las tres sin conectar: si no se puede abrir el viaje, se dice debajo de esa red'({ pagina, foto }) {
    await pagina.evaluate(() => window.hoy());
    await seVeBien(pagina, 'hoy');
    assert.equal(await pagina.getByRole('status').filter({ hasText: 'No conectado' }).count(), 3);
    await foto('hoy');
    const motivo = 'Conectar redes todavía no está disponible en tu cuenta.';
    await boton(pagina, 'Conectar WhatsApp').click();
    assert.deepEqual(await pagina.evaluate(() => window.pedidos), [['empezar', 'whatsapp']]);
    await contestar(pagina, { error: motivo });
    assert.equal(await avisoALaVista(pagina, 'WhatsApp'), motivo);
    await conFoco(pagina, 'Conectar WhatsApp', 'tras el aviso');
    await foto('hoy-conectar');
  },
  async 'al volver de la red, lo que pasó allá ya está a la vista debajo de ella'({ pagina, foto }) {
    const aviso = 'No se conectó nada. Puedes intentarlo cuando quieras.';
    await pagina.evaluate((whatsapp) => window.conEstado('no_conectado', { whatsapp }), aviso);
    assert.equal(await avisoALaVista(pagina, 'WhatsApp'), aviso);
    await seVeBien(pagina, 'al volver');
    await foto('al-volver', { fullPage: false });
  },
  async 'de vuelta de Meta: pregunta qué cuenta va a qué tienda, y al confirmar cambia su fila'({ pagina, foto }) {
    await volverCon(pagina, 'instagram', [{ id: '17840000000004321', nombre: '@panaderia.de.ejemplo.cholula' }]);
    const pregunta = 'Vas a conectar tu cuenta de Instagram @panaderia.de.ejemplo.cholula a tu tienda Panadería de Ejemplo de San Andrés Cholula';
    await conFoco(pagina, pregunta, 'al preguntar');
    await seVeBien(pagina, 'por confirmar', POR_CONFIRMAR);
    await foto('por-confirmar');
    await boton(pagina, 'Confirmar').press('Enter');
    await boton(pagina, 'Confirmando…').waitFor();
    await seVeBien(pagina, 'confirmando', POR_CONFIRMAR);
    await contestar(pagina, { error: 'Ya tienes otra cuenta de esa red. Primero quítala abajo con «Quitar y borrar»: con «Desconectar» no basta.' });
    await pagina.locator(POR_CONFIRMAR).getByRole('alert').waitFor();
    await conFoco(pagina, 'Confirmar', 'tras el fallo');
    await seVeBien(pagina, 'sin confirmar', POR_CONFIRMAR);
    await foto('por-confirmar-error');

    await boton(pagina, 'Confirmar').press('Enter');
    assert.deepEqual((await pagina.evaluate(() => window.pedidos)).at(-1), ['confirmar', 'comprobante-de-prueba', '17840000000004321']);
    await contestarCon(pagina, 'instagram', 'conectando');
    await pagina.locator(POR_CONFIRMAR).waitFor({ state: 'detached' });
    assert.equal(await pagina.getByRole('status').filter({ hasText: 'Instagram: Conectando…' }).count(), 1);
    await pagina.waitForFunction((lista) => document.activeElement?.matches(lista), LISTA, { timeout: 5_000 })
      .catch(() => assert.fail('al confirmar, el foco no pasa a la lista'));
  },
  async 'con varias cuentas se elige una, y No conectar lo dice'({ pagina, foto }) {
    await volverCon(pagina, 'messenger', [
      { id: '1001', nombre: 'Panadería de Ejemplo' }, { id: '1002', nombre: 'Panadería de Ejemplo' }, { id: '1003', nombre: null },
    ]);
    const opciones = pagina.locator(POR_CONFIRMAR).getByRole('radio');
    assert.equal(await opciones.count(), 3);
    for (const { height } of await Promise.all((await pagina.locator(`${POR_CONFIRMAR} label`).all()).map((opcion) => opcion.boundingBox()))) {
      assert.ok(height >= 44, `una opción mide ${height} px de alto`);
    }
    await boton(pagina, 'Confirmar').click();
    await pagina.locator(POR_CONFIRMAR).getByRole('alert').filter({ hasText: 'Elige una para continuar.' }).waitFor();
    await pagina.getByText('Panadería de Ejemplo (id que termina en 1002)', { exact: true }).click();
    assert.deepEqual(await opciones.evaluateAll((todas) => todas.map((opcion) => opcion.checked)), [false, true, false]);
    await seVeBien(pagina, 'varias cuentas', POR_CONFIRMAR);
    await foto('por-confirmar-varias');

    await boton(pagina, 'No conectar').press('Enter');
    await conFoco(pagina, 'No se conectó nada. Puedes intentarlo cuando quieras.', 'al decir que no');
    assert.equal((await pagina.evaluate(() => window.pedidos)).length, 1, 'decir que no conecta nada');
    await foto('no-conectar');
  },
  async 'todos los estados, en las tres redes, se pueda conectar o ya no'({ pagina, foto }) {
    const estados = await pagina.evaluate(() => window.estados);
    for (const [estado, sePuede] of estados.flatMap((uno) => [[uno, true], [uno, false]])) {
      const caso = `${estado}${sePuede ? '' : ' sin poder conectar'}`;
      await pagina.evaluate(([e, puede]) => window.conEstado(e, {}, puede), [estado, sePuede]);
      await seVeBien(pagina, caso);
      const aire = finDeLaPantalla(pagina) - await pagina.evaluate(ultimoAlFondo);
      assert.ok(aire >= 8, `${caso}: debajo del último botón quedan ${aire} px`);
      if (!sePuede) assert.equal(await pagina.getByRole('button', { name: /onectar (Instagram|Messenger|WhatsApp)$/ }).count(), 0, `${caso}: ofrece conectar`);
      await foto(caso.replaceAll(/[_ ]/g, '-'));
    }
  },
  async 'con teclado: el orden es el de la pantalla y siempre se ve dónde está'({ pagina, foto }) {
    await pagina.evaluate(() => window.conEstado('falta_permiso'));
    await boton(pagina, 'Opciones de Instagram').click();
    await pagina.evaluate(() => {
      const principio = document.querySelector('main');
      principio.tabIndex = -1;
      principio.focus();
    });
    const recorrido = [];
    for (;;) {
      await pagina.keyboard.press('Tab');
      const aqui = await pagina.evaluate(() => {
        const e = document.activeElement;
        if (!e || e === document.body) return null;
        const [marco, caja, lista] = [getComputedStyle(e), e.getBoundingClientRect(), document.querySelector('main ul').getBoundingClientRect()];
        const grosor = marco.outlineStyle === 'none' ? 0 : parseFloat(marco.outlineWidth);
        const hasta = grosor + parseFloat(marco.outlineOffset);
        return { nombre: e.textContent, grosor, cabe: !e.closest('ul') || (caja.left - hasta >= lista.left && caja.right + hasta <= lista.right) };
      });
      if (!aqui || recorrido.includes(aqui.nombre)) break;
      recorrido.push(aqui.nombre);
      assert.ok(aqui.grosor >= 2, `no se ve el foco en «${aqui.nombre}»`);
      assert.ok(aqui.cabe, `el foco de «${aqui.nombre}» sale cortado`);
      if (aqui.nombre === 'Volver a conectar Instagram') await foto('foco');
    }
    assert.deepEqual(recorrido, [
      'Configuración',
      'Volver a conectar Instagram', 'Opciones de Instagram', 'Comprobar de nuevo Instagram', 'Desconectar Instagram', 'Quitar y borrar Instagram',
      'Volver a conectar Messenger', 'Opciones de Messenger',
      'Volver a conectar WhatsApp', 'Opciones de WhatsApp',
    ]);
  },
  async 'mientras contesta se dice, y el foco no se pierde ni si falla ni si conecta'({ pagina, foto }) {
    await pagina.evaluate(() => window.conEstado('no_conectado'));
    await boton(pagina, 'Conectar Instagram').press('Enter');
    const espera = boton(pagina, 'Conectando… Instagram');
    await espera.waitFor();
    assert.equal(await espera.getAttribute('aria-disabled'), 'true');
    await espera.press('Enter');
    assert.deepEqual(await pagina.evaluate(() => window.pedidos), [['conectar', 'instagram']], 'dos veces seguidas cuentan una');
    await seVeBien(pagina, 'conectando');
    await foto('en-curso');
    await contestar(pagina, { error: 'No pudimos conectar Instagram.' });
    await pagina.getByRole('alert').waitFor();
    await conFoco(pagina, 'Conectar Instagram', 'tras el fallo');
    await boton(pagina, 'Conectar Instagram').press('Enter');
    await contestarCon(pagina, 'instagram', 'conectado');
    await conFoco(pagina, 'Opciones de Instagram', 'ya conectada');
    assert.equal(await pagina.getByRole('status').filter({ hasText: 'Instagram: Conectado' }).count(), 1);
  },
  async 'Desconectar: pregunta, se puede cancelar, y al confirmar el foco sigue en esa red'({ pagina, foto, movil }) {
    await pagina.evaluate(() => window.conEstado('conectado'));
    await boton(pagina, 'Opciones de Messenger').click();
    await seVeBien(pagina, 'opciones');
    await foto('opciones');
    await boton(pagina, 'Desconectar Messenger').press('Enter');
    const pregunta = pagina.getByRole('dialog', { name: '¿Desconectar Messenger?' });
    await pregunta.waitFor();
    assert.match(await pregunta.textContent(), /Tus conversaciones se quedan en Mensajes hasta 30 días; después se borran\./);
    await conFoco(pagina, 'Cancelar', 'al preguntar');
    await seVeBien(pagina, 'la pregunta', PREGUNTA);
    await foto('confirmar', { fullPage: false });
    await pagina.keyboard.press('Escape');
    await pregunta.waitFor({ state: 'detached' });
    await conFoco(pagina, 'Desconectar Messenger', 'al cancelar');
    assert.deepEqual(await pagina.evaluate(() => window.pedidos), []);

    await boton(pagina, 'Desconectar Messenger').press('Enter');
    const confirmar = pregunta.getByRole('button', { name: 'Desconectar', exact: true });
    if (movil) {
      // Un teléfono bajo, con las barras del navegador: la pregunta ya no cabe entera y se tiene que poder desplazar.
      await pagina.setViewportSize({ width: 375, height: 560 });
      await conLetraAlDoble(pagina, PREGUNTA, async (modo) => {
        await seVeBien(pagina, `la pregunta, ${modo}`, PREGUNTA);
        await foto(`${modo}-confirmar`, { fullPage: false });
        for (const parte of [pregunta.getByRole('heading'), confirmar, boton(pagina, 'Cancelar')]) {
          await parte.scrollIntoViewIfNeeded();
          const { y, height } = await parte.boundingBox();
          assert.ok(y >= 0 && y + height <= 560, `la pregunta, ${modo}: «${await parte.textContent()}» queda fuera de la pantalla`);
        }
      });
      await pagina.setViewportSize({ width: 375, height: 812 });
    }
    // Recién salida la pregunta, el botón rojo no cuenta.
    await pagina.waitForTimeout(500);
    await confirmar.click();
    await pregunta.getByRole('status').filter({ hasText: 'Desconectando… Messenger' }).waitFor({ timeout: 5_000 })
      .catch(() => assert.fail('mientras se desconecta, un lector de pantalla no oye nada'));
    await conFoco(pagina, 'Desconectar', 'mientras se desconecta');
    await pagina.keyboard.press('Escape');
    await seVeBien(pagina, 'desconectando', PREGUNTA);
    await foto('desconectando', { fullPage: false });
    await contestarCon(pagina, 'messenger', 'desconectado');
    await pregunta.waitFor({ state: 'detached' });
    assert.deepEqual(await pagina.evaluate(() => window.pedidos), [['desconectar', 'messenger']]);
    assert.equal(await pagina.getByRole('status').filter({ hasText: 'Messenger: Desconectado' }).count(), 1);
    await conFoco(pagina, 'Volver a conectar Messenger', 'ya desconectada');
  },
  async 'Quitar y borrar: conectada o ya desconectada, dice qué se borra, y al confirmar queda sin conectar'({ pagina, foto, movil }) {
    for (const estado of ['conectado', 'desconectado']) {
      await pagina.evaluate((e) => window.conEstado(e), estado);
      if (estado === 'conectado') await boton(pagina, 'Opciones de Messenger').click();
      await boton(pagina, 'Quitar y borrar Messenger').press('Enter');
      const pregunta = pagina.getByRole('dialog', { name: '¿Quitar Messenger (Panadería de Ejemplo de San Andrés Cholula) y borrar sus conversaciones?' });
      await pregunta.waitFor();
      assert.match(await pregunta.textContent(), /Se borran ahora mismo de VICINO y no se pueden recuperar\. En la app de Messenger no borramos nada\./);
      await conFoco(pagina, 'Cancelar', `al preguntar, ${estado}`);
      await seVeBien(pagina, `quitar, ${estado}`, PREGUNTA);
      await foto(`quitar-${estado}`, { fullPage: false });
      if (movil) await conLetraAlDoble(pagina, PREGUNTA, (modo) => seVeBien(pagina, `quitar, ${modo}`, PREGUNTA));
      await pagina.keyboard.press('Escape');
      await pregunta.waitFor({ state: 'detached' });
      await conFoco(pagina, 'Quitar y borrar Messenger', `al cancelar, ${estado}`);
      assert.deepEqual(await pagina.evaluate(() => window.pedidos), []);

      await boton(pagina, 'Quitar y borrar Messenger').press('Enter');
      await pregunta.waitFor();
      // Recién salida la pregunta, el botón rojo no cuenta.
      await pagina.waitForTimeout(500);
      await pregunta.getByRole('button', { name: 'Quitar y borrar', exact: true }).click();
      await pregunta.getByRole('status').filter({ hasText: 'Quitando… Messenger' }).waitFor({ timeout: 5_000 })
        .catch(() => assert.fail('mientras se quita, un lector de pantalla no oye nada'));
      await contestarCon(pagina, 'messenger', 'no_conectado');
      await pregunta.waitFor({ state: 'detached' });
      assert.deepEqual(await pagina.evaluate(() => window.pedidos), [['quitar', 'messenger', 'la-de-messenger']]);
      assert.equal(await pagina.getByRole('status').filter({ hasText: 'Messenger: No conectado' }).count(), 1);
      await conFoco(pagina, 'Conectar Messenger', `ya quitada, ${estado}`);
    }
  },
};

/** Ni lo que ocupa la letra ni dónde cae el dedo dependen del tema: con el teléfono en claro basta. */
const casosDelTelefono = {
  async 'Desconectar: el segundo toque de un doble toque no confirma'({ pagina }) {
    await pagina.evaluate(() => window.conEstado('conectado'));
    const pregunta = pagina.getByRole('dialog');
    const rojo = pregunta.getByRole('button', { name: 'Desconectar', exact: true });
    const pedidos = () => pagina.evaluate(() => window.pedidos);
    await boton(pagina, 'Opciones de Instagram').tap();
    await boton(pagina, 'Desconectar Instagram').tap();
    const { y: arriba, height: alto } = await rojo.boundingBox();
    await boton(pagina, 'Cancelar').tap();
    await pregunta.waitFor({ state: 'detached' });

    // El peor sitio en que se puede quedar la página: el botón de la fila, donde va a salir el rojo.
    const [x, y] = await boton(pagina, 'Desconectar Instagram').evaluate((deLaFila, altura) => {
      const mitad = () => { const c = deLaFila.getBoundingClientRect(); return [c.left + c.width / 2, c.top + c.height / 2]; };
      window.scrollBy(0, mitad()[1] - altura);
      return mitad();
    }, arriba + alto / 2);
    // Con el reloj parado van seguidos, por lenta que sea la máquina.
    await pagina.evaluate(() => { const ahora = performance.now(); performance.now = () => ahora; });
    await pagina.touchscreen.tap(x, y);
    assert.equal(await pagina.evaluate((punto) => document.elementFromPoint(...punto)?.textContent, [x, y]), 'Desconectar', 'el segundo toque tiene que caer en el botón rojo');
    await pagina.touchscreen.tap(x, y);
    await pagina.evaluate(() => { delete performance.now; });
    assert.deepEqual(await pedidos(), [], 'el doble toque desconectó sin preguntar');

    await pagina.waitForTimeout(500);
    await pagina.touchscreen.tap(x, y);
    assert.deepEqual(await pedidos(), [['desconectar', 'instagram']], 'un toque aparte sí confirma');
  },
  async 'con la letra al doble no se corta nada'({ pagina, foto }) {
    const alDoble = (caso, conFoto) => conLetraAlDoble(pagina, 'main', async (modo) => {
      await seVeBien(pagina, `${caso}, ${modo}`);
      if (conFoto) await foto(`${modo}-${caso.replaceAll(/[ _]/g, '-')}`);
    });
    for (const estado of await pagina.evaluate(() => window.estados)) {
      await pagina.evaluate((e) => window.conEstado(e), estado);
      for (const una of await pagina.getByRole('button', { name: /^Opciones/ }).all()) await una.click();
      await alDoble(estado, estado === 'mensajes_apagados');
    }
    await volverCon(pagina, 'messenger', [{ id: '1001', nombre: 'Panadería de Ejemplo' }, { id: '1002', nombre: 'Panadería de Ejemplo' }]);
    await boton(pagina, 'Confirmar').click();
    await conLetraAlDoble(pagina, 'main', async (modo) => {
      await seVeBien(pagina, `por confirmar, ${modo}`, POR_CONFIRMAR);
      await foto(`${modo}-por-confirmar`);
    });
    await pagina.evaluate(() => window.conEstado('conectado'));
    await boton(pagina, 'Opciones de Messenger').click();
    await boton(pagina, 'Comprobar de nuevo Messenger').click();
    await alDoble('comprobando');
    await contestar(pagina, { error: 'Todavía no se puede conectar Messenger. Por ahora, contesta a tus clientes en la app de Messenger.' });
    await pagina.getByRole('alert').waitFor();
    await alDoble('con un error', true);
  },
};

const navegador = await abrir(chromium);
let fallos = 0;
await Promise.all(pantallas.map(async ({ nombre, width, height, colorScheme }) => {
  const movil = esMovil(width);
  const pagina = await navegador.newPage({ viewport: { width, height }, colorScheme, hasTouch: movil });
  const errores = [];
  pagina.on('pageerror', (error) => errores.push(error.message));
  if (movil) {
    const cdp = await pagina.context().newCDPSession(pagina);
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 47, bottom: ZONA_SEGURA } });
  }
  await pagina.goto(base);
  await pagina.waitForFunction(() => window.lista);
  await pagina.evaluate((oscuro) => document.documentElement.classList.toggle('dark', oscuro), colorScheme === 'dark');
  const foto = (caso, opciones) => pagina.screenshot({ path: resolve(out, `${nombre}-${caso}.png`), fullPage: true, animations: 'disabled', ...opciones });
  const tocan = Object.entries(nombre === 'movil' ? { ...casos, ...casosDelTelefono } : casos);
  for (const [i, [caso, recorrer]] of tocan.entries()) {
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
