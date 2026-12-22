// Las pantallas REALES de /configuracion y /eliminar-cuenta en un navegador, para
// recorrer la baja de cuenta: sesion, rutas de la API, Google, Apple y
// navegacion son de mentira.
// No comprueba Auth ni el borrado: eso lo cubren las pruebas de las rutas y de
// la Edge Function.
//
//   node scripts/test-borrar-cuenta-ui.mjs            (Chromium de Playwright)
//   CANAL=msedge node scripts/test-borrar-cuenta-ui.mjs   (el Edge instalado)
//
// Deja una captura por caso en apps/web/test-results/borrar-cuenta.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const web = resolve(root, 'apps/web');
const req = createRequire(resolve(web, 'package.json'));
const { build } = createRequire(createRequire(resolve(root, 'package.json')).resolve('tsx/package.json'))('esbuild');
const { chromium } = req('@playwright/test');
const tailwind = req('@tailwindcss/postcss');
const postcss = createRequire(req.resolve('@tailwindcss/postcss'))('postcss');
const out = resolve(web, 'test-results/borrar-cuenta');
await mkdir(out, { recursive: true });

const ANA = '00000000-0000-4000-8000-00000000000a';
const BETO = '00000000-0000-4000-8000-00000000000b';
const CORREO = 'ana.maria.de.los.angeles@correo-de-prueba.example';

const dobles = {
  'next/navigation': `
    const ir=accion=>href=>{window.__f.rutas.push([accion,href]);};
    const router={push:ir('push'),replace:ir('replace'),refresh:()=>{}};
    export const useRouter=()=>router;
    export const usePathname=()=>location.pathname;
    export const useSearchParams=()=>new URLSearchParams(location.search);
    export function redirect(href){throw new Error('redirect '+href);}`,
  'next/image': `export default function Image({priority,fill,unoptimized,...p}){return <img {...p}/>;}`,
  '@sentry/nextjs': `export const captureException=()=>{};export const captureMessage=()=>{};`,
  'next/link': `export default function Link({href,children,prefetch,...p}){return <a {...p} href={href}>{children}</a>;}`,
  '@/lib/supabase/server': `export const createClient=async()=>({
    auth:{getUser:async()=>({data:{user:window.__f.usuario}})},
    from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:window.__f.perfil,error:null})})})}),
  });`,
  '@/lib/supabase/client': `export const createClient=()=>({auth:{}});`,
  '@/lib/pagos/flag': `export const pagosHabilitado=()=>false;`,
  '@/hooks/use-logout': `export const useLogout=()=>async()=>({});`,
  '@/lib/auth/native-oauth': `
    const entrar=con=>async(destino,opciones)=>{window.__f.entradas.push([con,destino,opciones??null]);return window.__f.entrada;};
    export const signInWithGoogle=entrar('google');export const signInWithApple=entrar('apple');`,
};

const paquete = await build({
  stdin: { resolveDir: web, loader: 'tsx', contents: `
    import {createRoot} from 'react-dom/client';
    import ConfiguracionPage from './app/(marketplace)/configuracion/page';
    import EliminarCuentaPage from './app/(marketplace)/eliminar-cuenta/page';
    window.__f=JSON.parse(sessionStorage.getItem('escena'));
    document.documentElement.classList.toggle('dark',window.__f.oscuro);
    window.fetch=async(url,opciones)=>{
      const cuerpo=JSON.parse(opciones.body);window.__f.peticiones.push([url,cuerpo]);
      const respuesta=window.__f.respuestas.shift();
      if(!respuesta)throw new Error('Peticion sin respuesta preparada: '+url);
      if(respuesta.sinRed)throw new TypeError('Failed to fetch');
      return new Response(JSON.stringify(respuesta.cuerpo),{status:respuesta.status});
    };
    const q=new URLSearchParams(location.search);
    const Pagina=location.pathname==='/eliminar-cuenta'?EliminarCuentaPage:ConfiguracionPage;
    const contenido=await Pagina({searchParams:Promise.resolve({eliminar:q.get('eliminar')??undefined})});
    createRoot(document.getElementById('raiz')).render(<main>{contenido}</main>);
  ` },
  bundle: true, write: false, format: 'esm', platform: 'browser', jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
  alias: { '@vicino/shared': resolve(root, 'packages/shared/src/index.ts') },
  tsconfig: resolve(web, 'tsconfig.json'),
  plugins: [{ name: 'dobles', setup(b) {
    b.onResolve({ filter: /.*/ }, (a) => (Object.hasOwn(dobles, a.path) ? { path: a.path, namespace: 'doble' } : undefined));
    b.onLoad({ filter: /.*/, namespace: 'doble' }, (a) => ({ loader: 'tsx', resolveDir: web, contents: dobles[a.path] }));
  } }],
});
const archivoCss = resolve(web, 'app/globals.css');
const css = (await postcss([tailwind({ base: web })]).process(await readFile(archivoCss, 'utf8'), { from: archivoCss })).css;
const html = '<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><link rel="stylesheet" href="/estilo.css"><body class="font-sans antialiased bg-background text-foreground"><div id="raiz"></div><script type="module" src="/paquete.js"></script></body></html>';
const tipos = { '/paquete.js': ['text/javascript', paquete.outputFiles[0].text], '/estilo.css': ['text/css', css] };
const servidor = createServer((peticion, respuesta) => {
  const [tipo, cuerpo] = tipos[new URL(peticion.url, 'http://localhost').pathname] ?? ['text/html', html];
  respuesta.setHeader('Content-Type', `${tipo}; charset=utf-8`);
  respuesta.end(cuerpo);
});
await new Promise((listo) => servidor.listen(0, '127.0.0.1', listo));
const base = `http://127.0.0.1:${servidor.address().port}`;

const metodos = (cambios) => ({ contrasena: false, proveedores: [], correo: CORREO, correoOculto: false, ...cambios });
const pide = (cambios) => ({ status: 403, cuerpo: { code: 'identidad_requerida', error: 'x', metodos: metodos(cambios) } });
const BORRADA = { status: 200, cuerpo: { success: true } };
const baja = (credencial) => ['/api/account/delete', { confirmText: 'ELIMINAR', userId: ANA, ...credencial }];
const pedirCodigo = ['/api/account/delete/codigo', { userId: ANA }];

const boton = (pagina, nombre) => pagina.getByRole('button', { name: nombre, exact: true });
const estado = (pagina) => pagina.evaluate(() => ({ peticiones: window.__f.peticiones, rutas: window.__f.rutas, entradas: window.__f.entradas }));
async function escribirEliminar(pagina) {
  await pagina.getByLabel('Escribe ELIMINAR para confirmar').fill('ELIMINAR');
  await boton(pagina, 'Confirmar eliminación de cuenta').click();
}
async function llegarAlPaso(pagina) {
  await boton(pagina, 'Eliminar mi cuenta').click();
  await escribirEliminar(pagina);
  await pagina.getByText('Confirma que eres tú', { exact: true }).waitFor();
}
async function terminada(pagina) {
  await pagina.waitForFunction(() => window.__f.rutas.length > 0);
  assert.deepEqual((await estado(pagina)).rutas, [['push', '/cuenta-eliminada']]);
}

const casos = {
  'sesion reciente: no pide nada mas': {
    respuestas: [BORRADA],
    async recorrer(pagina) {
      await boton(pagina, 'Eliminar mi cuenta').click();
      await pagina.getByText(CORREO).waitFor();
      await escribirEliminar(pagina);
      await terminada(pagina);
      assert.deepEqual((await estado(pagina)).peticiones, [baja()]);
    },
  },
  'con contraseña: se equivoca, corrige y borra': {
    respuestas: [
      pide({ contrasena: true, proveedores: ['google'] }),
      { status: 403, cuerpo: { code: 'identidad_incorrecta', error: 'La contraseña no es correcta.' } },
      BORRADA,
    ],
    async recorrer(pagina, foto) {
      await llegarAlPaso(pagina);
      assert.equal(await pagina.evaluate(() => document.activeElement?.textContent), 'Confirma que eres tú');
      const campo = pagina.getByLabel('Tu contraseña');
      assert.equal(await campo.getAttribute('type'), 'password');
      assert.equal(await campo.getAttribute('autocomplete'), 'current-password');
      assert.equal(await boton(pagina, 'Eliminar mi cuenta').isDisabled(), true, 'sin contraseña no se puede borrar');
      await campo.fill('equivocada');
      await campo.press('Enter');
      await pagina.getByRole('alert').getByText('La contraseña no es correcta.').waitFor();
      await foto('error');
      await campo.fill('la-buena');
      await boton(pagina, 'Eliminar mi cuenta').click();
      await terminada(pagina);
      assert.deepEqual((await estado(pagina)).peticiones, [baja(), baja({ contrasena: 'equivocada' }), baja({ contrasena: 'la-buena' })]);
    },
  },
  'con Google: codigo por correo, y completar el codigo no borra solo': {
    respuestas: [pide({ proveedores: ['google'] }), { status: 200, cuerpo: { success: true } }, BORRADA],
    async recorrer(pagina, foto) {
      await llegarAlPaso(pagina);
      assert.equal(await pagina.getByLabel('Tu contraseña').count(), 0, 'no tiene contraseña: no se le pide');
      await foto('antes');
      await boton(pagina, 'Enviarme un código').click();
      const campo = pagina.getByLabel('Código de 6 dígitos para eliminar tu cuenta');
      await campo.fill('135 790');
      await pagina.waitForTimeout(300);
      assert.equal((await estado(pagina)).peticiones.length, 2, 'completar el codigo no debe enviarlo');
      await foto('codigo');
      await boton(pagina, 'Eliminar mi cuenta').click();
      await terminada(pagina);
      assert.deepEqual((await estado(pagina)).peticiones, [baja(), pedirCodigo, baja({ codigo: '135790' })]);
    },
  },
  'sin correos disponibles: lo dice y deja entrar con Google': {
    respuestas: [
      pide({ proveedores: ['google'] }),
      { status: 429, cuerpo: { code: 'limite', error: 'Ahora no podemos enviar más correos. Confirma de otra forma o inténtalo en una hora.' } },
    ],
    async recorrer(pagina, foto) {
      await llegarAlPaso(pagina);
      await boton(pagina, 'Enviarme un código').click();
      await pagina.getByRole('alert').getByText('Ahora no podemos enviar más correos.').waitFor();
      await foto('limite');
      await boton(pagina, 'Volver a entrar con Google').click();
      assert.equal(await pagina.getByRole('alert').count(), 0);
      await foto('google');
      await boton(pagina, 'Continuar con Google').click();
      assert.deepEqual((await estado(pagina)).entradas, [['google', `/configuracion?eliminar=${ANA}`, { elegirCuenta: true }]]);
    },
  },
  'ya se le mando un codigo hace menos de un minuto: puede escribirlo': {
    respuestas: [
      pide({ proveedores: ['google'] }),
      { status: 429, cuerpo: { code: 'espera', segundos: 42, error: 'Espera 42 segundos para pedir otro código.' } },
    ],
    async recorrer(pagina) {
      await llegarAlPaso(pagina);
      await boton(pagina, 'Enviarme un código').click();
      await pagina.getByLabel('Código de 6 dígitos para eliminar tu cuenta').waitFor();
      await pagina.getByText(/Puedes pedir otro en 4\d s\./).waitFor();
      assert.equal(await boton(pagina, 'Enviar otro código').count(), 0);
    },
  },
  'correo oculto de Apple: primero Apple, y en la app se termina al volver': {
    respuestas: [pide({ proveedores: ['apple'], correoOculto: true, correo: 'abc123def4@privaterelay.appleid.com' }), BORRADA],
    async recorrer(pagina, foto) {
      await llegarAlPaso(pagina);
      await foto('apple');
      await boton(pagina, 'Recibir un código por correo').waitFor();
      await boton(pagina, 'Continuar con Apple').click();
      assert.deepEqual((await estado(pagina)).entradas, [['apple', `/configuracion?eliminar=${ANA}`, null]]);
      // En la app Apple se abre encima y esta pantalla sigue montada debajo.
      await escribirEliminar(pagina);
      await terminada(pagina);
      assert.deepEqual((await estado(pagina)).peticiones, [baja(), baja()]);
    },
  },
  'no se pudo abrir Google: lo dice y deja las otras formas': {
    entrada: { error: 'Error al conectar con Google. Intenta de nuevo.' },
    respuestas: [pide({ contrasena: true, proveedores: ['google'] })],
    async recorrer(pagina) {
      await llegarAlPaso(pagina);
      await boton(pagina, 'Volver a entrar con Google').click();
      await boton(pagina, 'Continuar con Google').click();
      await pagina.getByRole('alert').getByText('Error al conectar con Google.').waitFor();
      assert.equal(await boton(pagina, 'Continuar con Google').isDisabled(), false);
      await boton(pagina, 'Usar mi contraseña').click();
      await pagina.getByLabel('Tu contraseña').waitFor();
    },
  },
  'vuelve de identificarse con la misma cuenta: hay que escribir ELIMINAR otra vez': {
    busqueda: `?eliminar=${ANA}`,
    respuestas: [BORRADA],
    async recorrer(pagina, foto) {
      const campo = pagina.getByLabel('Escribe ELIMINAR para confirmar');
      await campo.waitFor();
      assert.equal(await campo.inputValue(), '');
      assert.equal(await boton(pagina, 'Confirmar eliminación de cuenta').isDisabled(), true);
      assert.deepEqual((await estado(pagina)).peticiones, [], 'una direccion no borra nada por si sola');
      await pagina.waitForFunction(() => {
        const caja = document.querySelector('[aria-label="Confirmar eliminación de cuenta"]').getBoundingClientRect();
        return caja.top >= 0 && caja.bottom <= innerHeight;
      });
      await foto('de-vuelta');
      await escribirEliminar(pagina);
      await terminada(pagina);
    },
  },
  'vuelve con OTRA cuenta: no se abre la baja de esa': {
    busqueda: `?eliminar=${BETO}`,
    respuestas: [],
    async recorrer(pagina, foto) {
      await pagina.getByRole('alert').getByText('Entraste con otra cuenta').waitFor();
      assert.equal(await pagina.getByLabel('Escribe ELIMINAR para confirmar').count(), 0);
      await foto('otra-cuenta');
    },
  },
  'cancelar deja todo como estaba': {
    respuestas: [pide({ contrasena: true })],
    async recorrer(pagina) {
      await llegarAlPaso(pagina);
      await pagina.getByLabel('Tu contraseña').fill('algo');
      await boton(pagina, 'Cancelar').click();
      await boton(pagina, 'Eliminar mi cuenta').click();
      assert.equal(await pagina.getByLabel('Escribe ELIMINAR para confirmar').inputValue(), '');
      assert.equal((await estado(pagina)).peticiones.length, 1);
    },
  },
  'pagina publica con sesion: se borra ahi mismo, y Google regresa ahi': {
    ruta: '/eliminar-cuenta',
    titulo: 'Elimina tu cuenta desde aquí',
    respuestas: [pide({ proveedores: ['google'] }), BORRADA],
    async recorrer(pagina, foto) {
      await foto('publica');
      await llegarAlPaso(pagina);
      await pagina.getByRole('link', { name: 'Pide la baja por correo' }).click();
      await pagina.waitForFunction(() => {
        const { top } = document.getElementById('por-correo').getBoundingClientRect();
        return top >= 0 && top < innerHeight;
      });
      await boton(pagina, 'Volver a entrar con Google').click();
      await boton(pagina, 'Continuar con Google').click();
      assert.deepEqual((await estado(pagina)).entradas, [['google', `/eliminar-cuenta?eliminar=${ANA}`, { elegirCuenta: true }]]);
      await escribirEliminar(pagina);
      await terminada(pagina);
    },
  },
  'cuenta a medio borrar: la pagina publica abre la baja y se termina': {
    ruta: '/eliminar-cuenta',
    titulo: 'Falta un paso para eliminar tu cuenta',
    perfil: null,
    respuestas: [BORRADA],
    async recorrer(pagina, foto) {
      await boton(pagina, 'Cerrar sesión').waitFor();
      assert.deepEqual((await estado(pagina)).peticiones, [], 'abrir la pagina no borra nada');
      await foto('a-medias');
      await escribirEliminar(pagina);
      await terminada(pagina);
      assert.deepEqual((await estado(pagina)).peticiones, [baja()]);
    },
  },
  'pagina publica sin sesion: las instrucciones de siempre y un enlace para entrar': {
    ruta: '/eliminar-cuenta',
    titulo: 'Eliminar tu cuenta de VICINO',
    usuario: null,
    respuestas: [],
    async recorrer(pagina, foto) {
      assert.equal(await boton(pagina, 'Eliminar mi cuenta').count(), 0);
      for (const nombre of ['inicia sesión', 'sign in']) {
        assert.equal(await pagina.getByRole('link', { name: nombre, exact: true }).getAttribute('href'), '/login?next=%2Feliminar-cuenta');
      }
      await foto('publica-sin-sesion');
    },
  },
  'sin red: lo dice en español y se puede reintentar': {
    respuestas: [{ sinRed: true }, BORRADA],
    async recorrer(pagina) {
      await boton(pagina, 'Eliminar mi cuenta').click();
      await escribirEliminar(pagina);
      await pagina.getByRole('alert').getByText('No pudimos conectar.').waitFor();
      await boton(pagina, 'Confirmar eliminación de cuenta').click();
      await terminada(pagina);
    },
  },
};

const pantallas = [
  { nombre: 'movil', viewport: { width: 375, height: 812 }, tema: 'light' },
  { nombre: 'movil-oscuro', viewport: { width: 375, height: 812 }, tema: 'dark' },
  { nombre: 'escritorio', viewport: { width: 1280, height: 800 }, tema: 'light' },
];
const navegador = await chromium.launch({ channel: process.env.CANAL });
let fallos = 0;
try {
  for (const { nombre: pantalla, viewport, tema } of pantallas) {
    for (const [caso, datos] of Object.entries(casos)) {
      const { ruta = '/configuracion', titulo = 'Configuración', busqueda = '', entrada = {}, respuestas, recorrer } = datos;
      const { usuario = { id: ANA, email: CORREO }, perfil = { id: ANA } } = datos;
      const pagina = await navegador.newPage({ viewport, colorScheme: tema });
      pagina.setDefaultTimeout(15_000);
      const errores = [];
      pagina.on('pageerror', (error) => errores.push(error.message));
      const escena = { usuario, perfil, oscuro: tema === 'dark', respuestas, entrada, peticiones: [], rutas: [], entradas: [] };
      await pagina.addInitScript((texto) => sessionStorage.setItem('escena', texto), JSON.stringify(escena));
      const foto = async (paso) => {
        const ancho = await pagina.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        assert.ok(ancho <= 1, `se sale ${ancho}px a lo ancho en «${paso}»`);
        await pagina.screenshot({ path: resolve(out, `${pantalla}-${paso}.png`), fullPage: true });
      };
      try {
        await pagina.goto(`${base}${ruta}${busqueda}`);
        await pagina.getByRole('heading', { name: titulo }).waitFor();
        await recorrer(pagina, foto);
        assert.deepEqual(errores, []);
        console.log(`✔ [${pantalla}] ${caso}`);
      } catch (error) {
        fallos += 1;
        console.log(`✖ [${pantalla}] ${caso}\n    ${error.message.split('\n').slice(0, 6).join('\n    ')} ${errores.join('; ')}`);
      }
      await pagina.close();
    }
  }
} finally {
  await navegador.close();
  servidor.close();
}
console.log(fallos === 0 ? 'Todo bien' : `${fallos} casos fallaron`);
process.exitCode = fallos === 0 ? 0 : 1;
