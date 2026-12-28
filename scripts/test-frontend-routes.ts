import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fetchConLimite } from '../apps/web/lib/supabase/fetch-con-limite';
const require = createRequire(new URL('../apps/web/package.json', import.meta.url));
const ts = require('typescript') as typeof import('typescript');
const esbuild = require(require.resolve('esbuild', { paths: [require.resolve('tsx')] })) as { build: (options: object) => Promise<{ outputFiles: Array<{ text: string }> }> };
const { createClient } = require('@supabase/supabase-js') as typeof import('../apps/web/node_modules/@supabase/supabase-js');
const web = fileURLToPath(new URL('../apps/web', import.meta.url));

// Nucleos en los que la pagina del chat, chat-list-data.ts y markAsRead
// delegan sus consultas: se compilan DE VERDAD con el archivo de entrada,
// porque son la logica que estas pruebas miden (un stub `()=>null` dejaria la
// pagina, getChatList y markAsRead sin ninguna consulta). Sus propias
// importaciones se aislan con las mismas reglas que las del archivo de entrada.
const REALES: Record<string, string> = {
  '@/lib/chat/cargar-chat': path.join(web, 'lib/chat/cargar-chat.ts'),
  '@/lib/chat/lista-core': path.join(web, 'lib/chat/lista-core.ts'),
  '@/lib/chat/nucleos/marcar-leido': path.join(web, 'lib/chat/nucleos/marcar-leido.ts'),
  '@/lib/chat/nucleos/no-leidos': path.join(web, 'lib/chat/nucleos/no-leidos.ts'),
  // Ordena las filas del inicio: un stub las dejaria sin publicaciones.
  '@/lib/geo/orden-por-cercania': path.join(web, 'lib/geo/orden-por-cercania.ts'),
  // Reparte «Recientes» por cuenta: igual, un stub las dejaria sin publicaciones.
  '@/lib/publicaciones/repartir-por-cuenta': path.join(web, 'lib/publicaciones/repartir-por-cuenta.ts'),
  // Pide los avisos legales de quien no tiene cuenta: un stub diria que no se consultan.
  '@/lib/legal/avisos-para-visitas': path.join(web, 'lib/legal/avisos-para-visitas.ts'),
  // Lee las resenas del perfil y lanza si la lectura falla: un stub diria que no hay.
  '@/lib/perfil/resenas': path.join(web, 'lib/perfil/resenas.ts'),
  // Le pide a la base cada pagina de /buscar: un stub la dejaria sin ninguna consulta.
  '@/lib/catalogo/buscar-publicaciones': path.join(web, 'lib/catalogo/buscar-publicaciones.ts'),
  // Pone en cada fila por que se cobra su precio: un stub las dejaria sin publicaciones.
  '@/lib/precio/leer-unidades': path.join(web, 'lib/precio/leer-unidades.ts'),
};

export async function load(file: string, client: object, overrides: Record<string, string> = {}) {
  const mocks = new Map<string, string>();
  const reales = new Map<string, string>();
  const archivos = [file];
  // for...of tambien recorre los nucleos que se agregan a `archivos` en el camino.
  for (const actual of archivos) {
    const source = readFileSync(actual, 'utf8');
    const tree = ts.createSourceFile(actual, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    for (const statement of tree.statements) {
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) || statement.importClause?.isTypeOnly) continue;
      const specifier = statement.moduleSpecifier.text;
      const real = Object.hasOwn(overrides, specifier) ? undefined : REALES[specifier];
      if (real) {
        if (!reales.has(specifier)) { reales.set(specifier, real); archivos.push(real); }
        continue;
      }
      // zod, react y @vicino/shared se cargan de verdad: los cargadores y acciones
      // validan esquemas compartidos (homeSearchSchema, respondPurchaseIntentSchema, etc.).
      if (specifier === 'next/server' || specifier === 'zod' || specifier === '@vicino/shared' || specifier === '@/lib/reviews/read' || specifier.startsWith('react')) continue;
      const names = statement.importClause?.namedBindings;
      const lines: string[] = [];
      if (statement.importClause?.name) lines.push('export default ()=>null;');
      if (names && ts.isNamedImports(names)) for (const spec of names.elements) {
        if (spec.isTypeOnly) continue;
        const name = (spec.propertyName ?? spec.name).text;
        let value = '()=>null';
        if (name === 'createClient') value = 'async()=>globalThis.__testClient';
        if (name === 'createServerClient') value = '(_url,_key,options)=>{options.cookies.setAll([{name:"synthetic-refresh",value:"synthetic",options:{httpOnly:true}}]);return globalThis.__testClient;}';
        if (name === 'fetchConLimite') value = '()=>globalThis.__testFetch';
        if (name === 'cookies') value = 'async()=>({get:()=>undefined})';
        if (name === 'headers') value = 'async()=>new Headers()';
        if (name === 'CABECERA_RUTA') value = '"x-vicino-ruta"';
        if (name === 'filasCampus') value = '()=>({filas:[],truncado:false})';
        if (name === 'marcarVerificadas') value = 'async(_client,products)=>products';
        if (name === 'redirect' || name === 'notFound') value = `()=>{throw new Error("UNEXPECTED_${name}")}`;
        if (name === 'catalogFailure') value = '()=>({kind:"network",message:"unavailable"})';
        if (name === 'legalStateSchema') value = '{safeParse:(v)=>({success:true,data:v&&typeof v==="object"&&"confirmed" in v?v:{confirmed:true,documents:[]}})}';
        if (name === 'rutaConfirmacionCuenta') value = '()=>"/confirmar-cuenta"';
        if (name === 'esCategoriaDeFicha') value = '(c)=>typeof c==="string"&&c.length>0';
        if (name === 'CATEGORIES') value = '[]';
        if (name === 'cargarPendientes') value = 'async()=>[]';
        if (name === 'parseRadiusCookie') value = '()=>25000';
        // El resolutor de sesion de los cargadores de /api/session (lib/session-auth.ts):
        // aqui se reproduce su contrato real —usuario del cliente sintetico, o
        // error lanzado si Auth no contesta— para que las pruebas de timeout
        // sigan llegando a la consulta y no se corten en un stub que devuelve null.
        if (name === 'usuarioOInvitado') value = 'async(c)=>{const r=await c.auth.getUser();if(r.error&&r.error.name!=="AuthSessionMissingError")throw r.error;return r.data.user;}';
        lines.push(`export const ${name}=${value};`);
      }
      if (names && ts.isNamespaceImport(names)) lines.push('export const captureException=()=>{};export const captureMessage=()=>{};');
      // Un nucleo y el archivo de entrada pueden pedir lo mismo: cada export una vez.
      const previas = (mocks.get(specifier) ?? '').split('\n');
      mocks.set(specifier, [...previas, ...lines.filter((line) => !previas.includes(line))].join('\n'));
    }
  }
  for (const [name, source] of Object.entries(overrides)) mocks.set(name, source);
  const result = await esbuild.build({ entryPoints: [file], bundle: true, platform: 'node', format: 'cjs', write: false, jsx: 'automatic', tsconfig: path.join(web, 'tsconfig.json'),
    plugins: [{ name: 'isolated-imports', setup(build: { onResolve: (options: object, cb: (args: { path: string; kind: string; importer: string }) => unknown) => void; onLoad: (options: object, cb: (args: { path: string }) => unknown) => void }) {
      build.onResolve({ filter: /.*/ }, (args) => {
        if (args.kind === 'entry-point' || args.path === '@/lib/reviews/read') return undefined;
        if (reales.has(args.path)) return { path: reales.get(args.path) };
        if (mocks.has(args.path)) return { path: args.path, namespace: 'fake' };
        if (args.importer.replace(/\\/g, '/').endsWith('/lib/reviews/read.ts') && args.path === './contracts') return undefined;
        return { path: args.path, external: true };
      });
      build.onLoad({ filter: /.*/, namespace: 'fake' }, (args) => ({ contents: mocks.get(args.path), loader: 'js' }));
    } }],
  });
  const module = { exports: {} as { default: (props: object) => Promise<unknown>; updateSession: (request: unknown) => Promise<{ status: number; headers: Headers; cookies: { get: (name: string) => unknown } }> } };
  const context = vm.createContext({ module, exports: module.exports, require, process: { env: { NEXT_PUBLIC_SUPABASE_URL: 'https://synthetic.invalid', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'synthetic' } },
    __testClient: client, __testShared: require('@vicino/shared'), __testFetch: async () => { throw new Error('unexpected transport'); }, fetch, Headers, URL, Response, crypto, console });
  new vm.Script(result.outputFiles[0]!.text, { filename: file }).runInContext(context);
  return module.exports;
}

function clientWithTimeout() {
  let requests = 0;
  const client = createClient('https://synthetic.invalid', 'synthetic', { accessToken: async () => 'synthetic', global: {
    fetch: fetchConLimite(async () => { requests++; throw new DOMException('VICINO_READ_TIMEOUT', 'TimeoutError'); }, 'https://synthetic.invalid'),
  } });
  return { requests: () => requests, client: { from: client.from.bind(client), rpc: client.rpc.bind(client), auth: { getUser: async () => ({ data: { user: { id: 'synthetic-user' } }, error: null }) } } };
}

for (const route of ['(marketplace)/chat/[id]/page.tsx', 'seller/page.tsx', 'seller/layout.tsx']) {
  test(`timeout no produce exito vacio/404/redirect: ${route}`, async () => {
    const fixture = clientWithTimeout();
    const page = await load(path.join(web, 'app', route), fixture.client);
    await assert.rejects(page.default({ params: Promise.resolve({ id: 'synthetic-chat' }), searchParams: Promise.resolve({}), children: null }), (error: { message?: string }) => {
      assert.doesNotMatch(error.message ?? '', /UNEXPECTED_/);
      assert.match(error.message ?? '', /VICINO_READ_TIMEOUT|No se pued|No se pud/);
      return true;
    });
    assert.ok(fixture.requests() > 0);
  });
}

test('middleware: timeout devuelve 503 sin conceder acceso ni perder cookies renovadas', async () => {
  const fixture = clientWithTimeout();
  const middleware = await load(path.join(web, 'lib/supabase/middleware.ts'), fixture.client);
  const { NextRequest } = require('next/server') as { NextRequest: new (url: string) => unknown };
  const response = await middleware.updateSession(new NextRequest('https://synthetic.invalid/seller'));
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('location'), null);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.ok(response.cookies.get('synthetic-refresh'));
});

for (const [file, name, input] of [["profile-session-data.ts", "getProfileSession", "core"], ["chat-list-data.ts", "getChatList", undefined]] as const) {
  test(`session data timeout remains an error: ${file}`, async () => {
    const fixture = clientWithTimeout();
    const loaded = await load(path.join(web, "lib", file), fixture.client) as unknown as Record<string, (input: unknown) => Promise<unknown>>;
    await assert.rejects(loaded[name]!(input));
    assert.ok(fixture.requests() > 0);
  });
}

// El inicio NO lanza cuando cae el feed: devuelve el valor con
// feedResultado.failure para que la portada pinte la causa (CatalogQueryState)
// en vez de un exito vacio. Es la ruta /api/session/home la que convierte ese
// estado en 503 para la revalidacion en segundo plano.
test('home timeout is a visible failure, never an empty feed', async () => {
  const fixture = clientWithTimeout();
  const loaded = await load(path.join(web, 'lib', 'home-session-data.ts'), fixture.client) as unknown as {
    getHomeSession: (input: unknown) => Promise<{ value: { feedResultado: { products: unknown; failure: unknown }; all: unknown[] } }>;
  };
  const result = await loaded.getHomeSession({});
  assert.ok(result.value.feedResultado.failure, 'el fallo del feed viaja en el valor');
  assert.equal(result.value.feedResultado.products, null);
  assert.equal(result.value.all.length, 0);
  assert.ok(fixture.requests() > 0);
});

test('buscar timeout renders failure instead of empty success', async () => {
  const fixture = clientWithTimeout();
  const page = await load(path.join(web, 'app/(marketplace)/buscar/page.tsx'), fixture.client);
  const tree = await page.default({ searchParams: Promise.resolve({}) });
  const serialized = JSON.stringify(tree);
  assert.match(serialized, /los resultados de búsqueda/);
  assert.match(serialized, /unavailable/);
  assert.ok(fixture.requests() > 0);
});
