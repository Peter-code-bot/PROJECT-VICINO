import { expect, test } from "@playwright/test";
import { createRequire } from "node:module";
import path from "node:path";

const web = path.resolve(__dirname, "..");
const requireLocal = createRequire(path.join(web, "package.json"));
type Llamada = { nombre: string; args: { p_en_primer_plano?: boolean; p_orden?: number; p_sesion_id: string; p_evento?: string; p_publicacion_id?: string } };
type Ensayo = Window & {
  llamadas: Llamada[];
  montarPresencia: () => void;
  estadoNativo: (activo: boolean) => void;
  montarRuta: (href: string) => void;
  montarInforme: () => void;
  montarCorteDiario: (corteListo: boolean) => void;
  cambiarCuenta: () => void;
  capturaActiva: boolean;
  consultasCaptura: number;
  demorarToque: boolean;
  resolverToque: () => void;
};
let script: string;

test.beforeAll(async () => {
  const esbuild = requireLocal(requireLocal.resolve("esbuild", { paths: [requireLocal.resolve("tsx")] }));
  const { outputFiles } = await esbuild.build({
    stdin: { contents: `
      import { createRoot } from 'react-dom/client';
      import { PresenciaPanelCapture } from './components/metricas/presencia-panel-capture';
      import { InteraccionesSesionCapture } from './components/metricas/interacciones-sesion-capture';
      import { InteraccionesSesionPanel } from './components/metricas/interacciones-sesion-panel';
      const root = createRoot(document.getElementById('root'));
      const ficha = '00000000-0000-4000-8000-000000000010';
      window.llamadas = [];
      window.capturaActiva = true;
      window.consultasCaptura = 0;
      window.montarPresencia = () => root.render(<PresenciaPanelCapture />);
      window.montarInforme = () => root.render(<InteraccionesSesionPanel dato={{
        estado: 'disponible', inicio: '2026-12-07', fin: '2026-12-14',
        pantallas: [{pantalla:'inicio',personas:6,sesiones:7,pulsaciones:11}],
        filas: [{evento:'inicio_guardar',personas:null,sesiones:null,pulsaciones:null}],
      }} />);
      window.montarCorteDiario = listo => root.render(<InteraccionesSesionPanel dato={{estado:'sin_medicion'}} secciones={listo ? {
        estado:'disponible',desde:'2026-12-15',hasta:'2026-12-16',
        secciones:[{seccion:'publicar',personas:6,filas:[
          {evento:'publicar:publicar',personas:6,sesiones:7,pulsaciones:11,ultima_hora:'2026-12-15T21:00:00+00:00'},
          {evento:'publicar:publicacion_creada',personas:6,sesiones:6,pulsaciones:6,ultima_hora:null},
        ]}],
      } : {estado:'recopilando',desde:'2026-12-15T21:00:00+00:00'}} />);
      window.montarRuta = href => {
        history.pushState(null, '', href);
        root.render(<><InteraccionesSesionCapture /><a href="#ficha" data-interaccion="inicio_abrir_ficha" data-interaccion-publicacion={ficha}>
          Abrir ficha<button onClick={e => { e.preventDefault(); e.stopPropagation(); }}
            data-interaccion="inicio_guardar" data-interaccion-publicacion={ficha}>Favorito</button>
        </a>{href === '/vendedor/tienda' && <div data-interaccion-tienda="tienda"><button data-interaccion="tienda_seguir">Seguir</button></div>}
        {href === '/vender' && <form onSubmit={e => e.preventDefault()}>
          <input required aria-label="Título privado" defaultValue="" />
          <button type="submit" data-interaccion-control="publicar">Publicar</button>
          <button type="button" data-interaccion-control="menu">Menú de cuenta</button>
          <button type="button" aria-label="Dato privado A">Otro botón A</button>
          <button type="button" aria-label="Dato privado B">Otro botón B</button>
        </form>}
        {href === '/?feed=solicitudes' && <button data-interaccion-control="publicar_solicitud">Publicar solicitud</button>}
        {href === '/comunidades/campus' && <button data-interaccion-control="publicar_comunidad">Publicar en comunidad</button>}
        </>);
      };
    `, resolveDir: web, loader: "tsx" },
    bundle: true, write: false, format: "iife", platform: "browser", jsx: "automatic",
    tsconfig: path.join(web, "tsconfig.json"),
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "sesiones-isolate", setup(build: {
      onResolve: (opts: object, cb: (args: { path: string }) => object) => void;
      onLoad: (opts: object, cb: (args: { path: string }) => object) => void;
    }) {
      build.onResolve({ filter: /^next\/navigation$|^@capacitor\/(core|app|network)$|^@\/lib\/supabase\/client$|^@\/app\/admin\/estadisticas\/consultar-sesiones$/ },
        ({ path }) => ({ path, namespace: "sesiones-fixture" }));
      build.onLoad({ filter: /.*/, namespace: "sesiones-fixture" }, ({ path }) => ({
        loader: "js",
        contents: path.endsWith("/consultar-sesiones")
          ? `export const consultarSesiones=async (_,form)=>form.get('usuario')==='permitida'
              ? {estado:'disponible',usuario:'permitida',eventos:[{sesion_id:'prueba',evento:'inicio_guardar',ocurrio_en:'2026-12-14T19:00:00Z',titulo:'Tarjeta de ejemplo'}]}
              : {estado:'sin_autorizacion'};`
          : path === "next/navigation"
          ? "export const usePathname=()=>location.pathname; export const useSearchParams=()=>new URLSearchParams(location.search);"
          : path === "@capacitor/core"
            ? "export const Capacitor={isNativePlatform:()=>true};"
            : path === "@capacitor/app"
              ? "export const App={getState:async()=>({isActive:true}),addListener:async (_,cb)=>{window.estadoNativo=isActive=>cb({isActive});return {remove:async()=>{}};}};"
              : path === "@capacitor/network"
                ? "export const Network={getStatus:async()=>({connected:true}),addListener:async()=>({remove:async()=>{}})};"
                : `export function createClient() {
                    return {
                      auth:{onAuthStateChange(cb) {
                        queueMicrotask(()=>cb('INITIAL_SESSION',{user:{id:'inicial'}}));
                        window.cambiarCuenta=()=>cb('SIGNED_IN',{user:{id:'otra'}});
                        return {data:{subscription:{unsubscribe(){}}}};
                      }},
                      rpc(nombre,args) {
                        if (nombre === 'puede_capturar_interacciones_panel') {
                          window.consultasCaptura++;
                          return {abortSignal:()=>Promise.resolve({data:window.capturaActiva,error:null})};
                        }
                        window.llamadas.push({nombre,args});
                        const respuesta=window.demorarToque && args.p_evento === 'inicio_guardar'
                          ? new Promise(resolve=>{window.resolverToque=()=>resolve({data:true,error:null});})
                          : Promise.resolve({data:true,error:null});
                        return {abortSignal:()=>respuesta,then:(si,no)=>respuesta.then(si,no)};
                      }
                    };
                  }`,
      }));
    } }],
  });
  script = outputFiles[0].text;
});

test.beforeEach(async ({ page }) => {
  await page.route("**/*", route => route.request().isNavigationRequest()
    ? route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' }) : route.abort());
  await page.goto("https://sesiones.test/");
  await page.addScriptTag({ content: script });
});

test("la app entra, sale y reanuda con órdenes consecutivos en el mismo documento", async ({ page }) => {
  await page.evaluate(() => (window as Ensayo).montarPresencia());
  const señales = () => page.evaluate(() => (window as Ensayo).llamadas
    .filter(({ nombre }) => nombre === "actualizar_presencia_panel").map(({ args }) => args));
  await expect.poll(async () => (await señales()).map(s => s.p_en_primer_plano)).toEqual([true]);
  await page.evaluate(() => (window as Ensayo).estadoNativo(false));
  await expect.poll(async () => (await señales()).map(s => s.p_en_primer_plano)).toEqual([true, false]);
  await page.evaluate(() => (window as Ensayo).estadoNativo(true));
  await expect.poll(async () => (await señales()).map(s => s.p_en_primer_plano)).toEqual([true, false, true]);
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  await expect.poll(async () => (await señales()).map(s => s.p_orden)).toEqual([1, 2, 3, 4]);
  const resultado = await señales();
  expect(resultado[3]?.p_en_primer_plano).toBe(false);
  expect(new Set(resultado.map(s => s.p_sesion_id)).size).toBe(1);
});

test("los toques anidados se distinguen y la sesión cambia al cambiar de cuenta", async ({ page }) => {
  await page.evaluate(() => (window as Ensayo).montarRuta("/"));
  const eventos = () => page.evaluate(() => (window as Ensayo).llamadas.map(({ args }) => args));
  await expect.poll(async () => (await eventos()).map(s => s.p_evento)).toEqual(["inicio_vista"]);
  await page.evaluate(() => { (window as Ensayo).demorarToque = true; });
  await page.getByRole("button", { name: "Favorito" }).click();
  await expect.poll(async () => (await eventos()).map(s => s.p_evento)).toEqual(["inicio_vista", "inicio_guardar"]);
  await page.evaluate(() => (window as Ensayo).montarRuta("/?feed=following"));
  expect((await eventos()).map(s => s.p_evento)).toEqual(["inicio_vista", "inicio_guardar"]);
  await page.evaluate(() => (window as Ensayo).resolverToque());
  await expect.poll(async () => (await eventos()).map(s => s.p_evento)).toEqual(["inicio_vista", "inicio_guardar", "siguiendo_vista"]);
  await page.evaluate(() => (window as Ensayo).montarRuta("/vendedor/ausente"));
  await expect(page.getByRole("button", { name: "Seguir" })).toHaveCount(0);
  await page.evaluate(() => (window as Ensayo).montarRuta("/vendedor/tienda"));
  await page.getByRole("button", { name: "Seguir" }).click();
  await expect.poll(async () => (await eventos()).map(s => s.p_evento)).toEqual(["inicio_vista", "inicio_guardar", "siguiendo_vista", "tienda_vista", "tienda_seguir"]);
  const antes = await eventos();
  expect(new Set(antes.map(s => s.p_sesion_id)).size).toBe(1);
  await page.evaluate(() => (window as Ensayo).cambiarCuenta());
  await expect.poll(async () => (await eventos()).length).toBe(6);
  expect((await eventos()).at(-1)?.p_sesion_id).not.toBe(antes[0]?.p_sesion_id);
});

test("Datos distingue el total por pantalla y abre el recorrido autorizado", async ({ page }) => {
  await page.evaluate(() => (window as Ensayo).montarInforme());
  await expect(page.getByText("Tocaron algún botón medido")).toBeVisible();
  await expect(page.getByText("6 personas", { exact: true })).toBeVisible();
  await expect(page.getByText("Muestra insuficiente", { exact: true })).toBeVisible();
  await page.getByText("Recorrido de una cuenta", { exact: true }).click();
  const usuario = page.getByRole("textbox", { name: "@usuario" });
  await usuario.fill("privada");
  await page.getByRole("button", { name: "Consultar", exact: true }).click();
  await expect(page.getByText("No hay un recorrido autorizado para esa cuenta.")).toBeVisible();
  await usuario.fill("permitida");
  await page.getByRole("button", { name: "Consultar", exact: true }).click();
  await expect(page.getByText("Tarjeta de ejemplo")).toBeVisible();
});

test("registra el menú, un intento inválido y controles sin exponer su texto", async ({ page }) => {
  await page.evaluate(() => (window as Ensayo).montarRuta("/vender"));
  const eventos = () => page.evaluate(() => (window as Ensayo).llamadas.map(({ args }) => args.p_evento));
  await expect.poll(eventos).toEqual(["publicar:vista"]);
  await page.getByRole("button", { name: "Publicar", exact: true }).click();
  await page.getByRole("button", { name: "Menú de cuenta" }).click();
  await page.getByRole("button", { name: "Dato privado A" }).click();
  await page.getByRole("button", { name: "Dato privado B" }).click();
  await expect.poll(async () => (await eventos()).length).toBe(5);
  const acciones = await eventos();
  expect(acciones.slice(1, 3)).toEqual(["publicar:publicar", "publicar:menu"]);
  expect(acciones[3]).toMatch(/^publicar:boton_[0-9a-f]{8}$/);
  expect(acciones[4]).toMatch(/^publicar:boton_[0-9a-f]{8}$/);
  expect(acciones[3]).not.toBe(acciones[4]);
  await page.evaluate(() => (window as Ensayo).montarRuta("/?feed=solicitudes"));
  await page.getByRole("button", { name: "Publicar solicitud" }).click();
  await page.evaluate(() => (window as Ensayo).montarRuta("/comunidades/campus"));
  await page.getByRole("button", { name: "Publicar en comunidad" }).click();
  await expect.poll(async () => (await eventos()).slice(5)).toEqual([
    "solicitudes:vista", "solicitudes:publicar_solicitud", "comunidades:vista", "comunidades:publicar_comunidad",
  ]);
  await page.evaluate(() => (window as Ensayo).montarRuta("/admin"));
  await page.getByRole("button", { name: "Favorito" }).click();
  expect((await eventos()).length).toBe(9);
});

test("con la captura apagada no envía vistas ni pulsaciones", async ({ page }) => {
  await page.evaluate(() => {
    const app = window as Ensayo;
    app.capturaActiva = false;
    app.montarRuta("/vender");
  });
  await expect.poll(() => page.evaluate(() => (window as Ensayo).consultasCaptura)).toBe(1);
  await page.getByRole("button", { name: "Publicar", exact: true }).click();
  await page.getByRole("button", { name: "Menú de cuenta" }).click();
  expect(await page.evaluate(() => (window as Ensayo).llamadas)).toHaveLength(0);
  expect(await page.evaluate(() => (window as Ensayo).consultasCaptura)).toBe(1);
});

test("muestra recopilación y un corte con intentos, publicaciones y hora de actividad", async ({ page }) => {
  await page.evaluate(() => (window as Ensayo).montarCorteDiario(false));
  await expect(page.getByRole("status")).toContainText("Recopilando desde");
  await page.evaluate(() => (window as Ensayo).montarCorteDiario(true));
  await page.getByText("Publicar y editar", { exact: true }).click();
  await expect(page.getByText("11 pulsaciones")).toBeVisible();
  await expect(page.getByText("6 publicaciones")).toBeVisible();
  await expect(page.getByText("Última hora con datos")).toBeVisible();
});
