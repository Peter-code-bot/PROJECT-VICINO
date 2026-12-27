import { expect, test } from "@playwright/test";
import { createRequire } from "node:module";
import path from "node:path";

const web = path.resolve(__dirname, "..");
const requireLocal = createRequire(path.join(web, "package.json"));
type Llamada = { nombre: string; args: { p_en_primer_plano?: boolean; p_orden?: number; p_sesion_id: string; p_evento?: string; p_evento_id?: string; p_publicacion_id?: string; p_categoria?: string } };
type Ensayo = Window & {
  llamadas: Llamada[];
  montarPresencia: () => void;
  estadoNativo: (activo: boolean) => void;
  montarRuta: (href: string) => void;
  montarInforme: () => void;
  montarCorteDiario: (corteListo: boolean) => void;
  cambiarCuenta: () => void;
  capturaActiva: boolean;
  categoriasActivas: boolean;
  inicioCategoriasActivas: boolean;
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
      import { EstadisticasPanel } from './components/metricas/estadisticas-panel';
      import { EstadisticasCategoriasPanel } from './components/metricas/estadisticas-categorias-panel';
      import { RespuestaConsultasPanel } from './components/metricas/respuesta-consultas-panel';
      const root = createRoot(document.getElementById('root'));
      const ficha = '00000000-0000-4000-8000-000000000010';
      window.llamadas = [];
      window.capturaActiva = true;
      window.categoriasActivas = true;
      window.inicioCategoriasActivas = true;
      window.consultasCaptura = 0;
      window.montarPresencia = () => root.render(<PresenciaPanelCapture />);
      let pantalla = 'estadisticas';
      let corteListo = true;
      window.irInforme = href => {
        history.pushState(null, '', href);
        dibujarInforme();
      };
      function dibujarInforme() {
        const query = new URLSearchParams(location.search);
        if (query.get('seccion') === 'general') {
          root.render(<RespuestaConsultasPanel dato={{estado:'disponible',inicio:'2026-12-21',fin:'2026-12-28',consultas:10,respondidas:5,mediana_minutos:120}} />);
          return;
        }
        if (query.get('seccion') === 'categorias') {
          const corte = {estado:'disponible',inicio:'2026-12-09',fin:'2026-12-16',
            filas:[{categoria:'Hogar y Jardín',slug:'hogar',total:31}]};
          root.render(<EstadisticasCategoriasPanel datos={{inicio:corte,buscadas:corte,solicitadas:corte,publicadas:{estado:'recopilando',inicio:'2026-12-16'}}} />);
          return;
        }
        root.render(<EstadisticasPanel seccion={query.get('seccion')} subseccion={query.get('subseccion')}
          dato={corteListo ? {
        estado:'disponible',desde:'2026-12-15',hasta:'2026-12-16',
        secciones:[{seccion:'chat',personas:12,filas:[
          {evento:'chat:abrir_confirmacion_venta',personas:8,sesiones:9,pulsaciones:16,ultima_hora:null,
            horas:[{hora:'2026-12-15T21:00:00+00:00',pulsaciones:16}]},
        ]},{seccion:'publicar',personas:6,filas:[
          {evento:'publicar:publicar',personas:6,sesiones:7,pulsaciones:11,ultima_hora:'2026-12-15T21:00:00+00:00'},
          {evento:'publicar:publicacion_creada',personas:6,sesiones:6,pulsaciones:6,ultima_hora:null},
        ]}],
      } : {estado:'recopilando',desde:'2026-12-15T21:00:00+00:00'}}
       ventas={pantalla === 'estadisticas' ? {
        inicio:'2026-12-15',fin:'2026-12-16',filas:[
          {accion:'solicitadas',total:13,personas:8},
          {accion:'comprador',total:9,personas:7},
          {accion:'vendedor',total:null,personas:null},
          {accion:'completadas',total:7,personas:5},
          {accion:'canceladas',total:null,personas:null},
        ]} : undefined}
        dominio={pantalla === 'estadisticas' ? {
          inicio:'2026-12-15',fin:'2026-12-16',filas:[
            {accion:'solicitudes_creadas',total:6,personas:5},
            {accion:'ofertas_enviadas',total:7,personas:5},
            {accion:'mensajes_enviados',total:15,personas:6},
            {accion:'comunidad_posts',total:null,personas:null},
            {accion:'comunidad_comentarios',total:0,personas:0},
            {accion:'comunidad_miembros',total:5,personas:5},
            {accion:'comunidad_invitaciones_creadas',total:0,personas:0},
            {accion:'comunidad_invitaciones_canjeadas',total:0,personas:0},
            {accion:'comunidad_eventos_creados',total:0,personas:0},
            {accion:'comunidad_eventos_rsvps',total:0,personas:0},
            {accion:'enlaces_externos',total:8,personas:5},
            {accion:'citas_creadas',total:0,personas:0},
            {accion:'resenas_enviadas',total:0,personas:0},
          ]} : undefined} />);
      }
      window.montarInforme = () => { pantalla = 'estadisticas'; window.irInforme('/admin/estadisticas'); };
      window.montarCorteDiario = listo => {
        pantalla = 'publicar';
        corteListo = listo;
        window.irInforme('/admin/estadisticas?seccion=mi-tienda&subseccion=formulario-publicacion');
      };
      window.montarRuta = href => {
        history.pushState(null, '', href);
        root.render(<><InteraccionesSesionCapture /><a href="#ficha" data-interaccion="inicio_abrir_ficha" data-interaccion-publicacion={ficha}>
          Abrir ficha<button onClick={e => { e.preventDefault(); e.stopPropagation(); }}
            data-interaccion="inicio_guardar" data-interaccion-publicacion={ficha}>Favorito</button>
        </a>{href === '/vendedor/tienda' && <div data-interaccion-tienda="tienda">
          <button data-interaccion="tienda_seguir">Seguir</button>
          <a href="https://wa.me/5210000000000" onClick={e => e.preventDefault()} data-interaccion-control="abrir_enlace_externo">WhatsApp externo</a>
          <a href="https://instagram.com/prueba" onClick={e => e.preventDefault()} data-interaccion-control="abrir_enlace_externo" data-sin-interacciones="">Enlace dueño</a>
        </div>}
        {href === '/vender' && <form onSubmit={e => e.preventDefault()}>
          <input required aria-label="Título privado" defaultValue="" />
          <button type="submit" data-interaccion-control="publicar">Publicar</button>
          <button type="button" data-interaccion-control="menu">Menú de cuenta</button>
          <button type="button" aria-label="Dato privado A">Otro botón A</button>
          <button type="button" aria-label="Dato privado B">Otro botón B</button>
        </form>}
        {href === '/' && <>
          <button type="button" data-interaccion-control="ir_solicitudes">Ir a Solicitudes</button>
          <a href="/buscar" onClick={e => e.preventDefault()} data-interaccion-control="ver_todas_categorias">Ver todas</a>
          <button type="button" data-interaccion="inicio_categoria" data-interaccion-inicio-categoria="ropa">Ropa</button>
          <button type="button" data-interaccion-control="quitar_filtro_categoria">Quitar Ropa</button>
          <button type="button" data-interaccion="inicio_categoria">Comunidad Universitaria</button>
        </>}
        {href === '/?feed=solicitudes' && <>
          <button data-interaccion-control="publicar_solicitud">Publicar solicitud</button>
          <a href="/chat?seller=1" onClick={e => e.preventDefault()} data-interaccion-control="aceptar_y_chatear">Escribirle</a>
        </>}
        {href === '/comunidades/campus' && <>
          <button data-interaccion-control="publicar_comunidad">Publicar en comunidad</button>
          <button data-interaccion-control="comentar_comunidad">Comentar</button>
          <button data-interaccion-control="asistir_evento">Asistiré</button>
        </>}
        {href === '/chat/prueba' && <button data-interaccion-control="abrir_confirmacion_venta">Confirmar venta</button>}
        {href.startsWith('/buscar') && <>
          <form role="search" data-interaccion-submit="ejecutar_busqueda" onSubmit={e => e.preventDefault()}>
            <input aria-label="Buscar en VICINO" defaultValue="tenis" />
          </form>
          <form role="search" onSubmit={e => e.preventDefault()}>
            <input aria-label="Buscar vacío" defaultValue="" />
          </form>
          <button type="button" data-interaccion-control="aplicar_filtros">Aplicar filtros</button>
          <a href="/ropa/tenis" onClick={e => e.preventDefault()} data-interaccion-control="abrir_publicacion" data-interaccion-publicacion={ficha}>Resultado tenis</a>
        </>}
        {href.startsWith('/buscar?') && !new URLSearchParams(location.search).has('page') &&
          <div data-interaccion-categoria={new URLSearchParams(location.search).get('category')}>Resultados</div>}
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
      build.onResolve({ filter: /^next\/(navigation|link)$|^@capacitor\/(core|app|network)$|^@\/lib\/supabase\/client$/ },
        ({ path }) => ({ path, namespace: "sesiones-fixture" }));
      build.onLoad({ filter: /.*/, namespace: "sesiones-fixture" }, ({ path }) => ({
        loader: "jsx",
        resolveDir: web,
        contents: path === "next/link"
          ? "export default function Link({href,prefetch,...props}) { return <a {...props} href={href} onClick={event=>{event.preventDefault();window.irInforme(href)}}/>; }"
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
                        if (nombre === 'registrar_busqueda_categoria_panel' && !window.categoriasActivas) {
                          return {abortSignal:()=>Promise.resolve({data:null,error:{code:'PGRST202'}})};
                        }
                        if (nombre === 'registrar_categoria_inicio_panel' && !window.inicioCategoriasActivas) {
                          return {abortSignal:()=>Promise.resolve({data:null,error:{code:'PGRST202'}})};
                        }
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

test("Datos abre los rankings y distingue las categorías sin un día completo", async ({ page }) => {
  await page.evaluate(() => (window as Ensayo).montarInforme());
  await page.getByRole("link").filter({ has: page.getByText("Categorías", { exact: true }) }).click();
  await expect(page.getByRole("list", { name: "Categorías más exploradas en Inicio" })).toContainText("Hogar y Jardín");
  await expect(page.getByRole("list", { name: "Categorías más buscadas" })).toContainText("Hogar y Jardín");
  await expect(page.getByRole("list", { name: "Categorías más solicitadas" })).toContainText("31 solicitudes");
  await expect(page.getByRole("region", { name: "Categorías con más publicaciones" })).toContainText("Recopilando el primer día completo");
});

test("Fase 3 separa visitantes y tiendas en enlaces externos, captura categorías en Inicio y Buscar y hace fallback en PGRST202", async ({ page }) => {
  // Vista admin: Tienda pública → Perfil de tienda
  await page.evaluate(() => (window as Ensayo).montarInforme());
  await page.getByRole("link").filter({ has: page.getByText("Tienda pública", { exact: true }) }).click();
  await page.getByRole("link", { name: "Perfil de tienda", exact: true }).click();
  await expect(page.getByRole("region", { name: "Acciones" })).toContainText("Abrir enlaces externos");
  await expect(page.getByRole("region", { name: "Resultados registrados" }).getByRole("listitem").filter({ hasText: "Tiendas con clics en enlaces externos" })).toContainText("5 tiendas únicas");

  // Enlaces externos: visitante cuenta (clic y botón central), dueño no cuenta
  await page.evaluate(() => (window as Ensayo).montarRuta("/vendedor/tienda"));
  await page.getByRole("link", { name: "WhatsApp externo" }).click();
  await page.getByRole("link", { name: "WhatsApp externo" }).click({ button: "middle" });
  await page.getByRole("link", { name: "Enlace dueño" }).click();
  await expect.poll(() => page.evaluate(() => (window as Ensayo).llamadas
    .filter(l => l.args.p_evento === "tienda:abrir_enlace_externo").length)).toBe(2);

  // Inicio: ver todas, quitar filtro, categoría del catálogo (con fallback PGRST202) y universidad genérica
  await page.evaluate(() => {
    const app = window as Ensayo;
    app.llamadas = [];
    app.inicioCategoriasActivas = false;
    app.montarRuta("/");
  });
  await page.getByRole("link", { name: "Ver todas" }).click();
  await page.getByRole("button", { name: "Quitar Ropa" }).click();
  await page.getByRole("button", { name: "Ropa", exact: true }).click();
  await page.getByRole("button", { name: "Comunidad Universitaria" }).click();
  await expect.poll(() => page.evaluate(() => (window as Ensayo).llamadas
    .filter(l => l.nombre === "registrar_interaccion_panel").map(l => l.args.p_evento))).toEqual([
    "inicio_vista",
    "inicio:ver_todas_categorias",
    "inicio:quitar_filtro_categoria",
    "inicio_categoria",
    "inicio_categoria",
  ]);
  const fallback = await page.evaluate(() => (window as Ensayo).llamadas.filter(l => l.nombre === "registrar_categoria_inicio_panel"));
  expect(fallback).toHaveLength(1);
  expect(fallback[0]?.args.p_categoria).toBe("ropa");
  const generalCat = await page.evaluate(() => (window as Ensayo).llamadas.filter(l => l.nombre === "registrar_interaccion_panel" && l.args.p_evento === "inicio_categoria"));
  expect(generalCat[0]?.args.p_evento_id).toBe(fallback[0]?.args.p_evento_id);

  // Buscar: Enter con texto, vacío no cuenta, filtros, publicación sin publicacion_id y paginación sin repetir buscar:filtro
  await page.evaluate(() => {
    const app = window as Ensayo;
    app.llamadas = [];
    app.montarRuta("/buscar?category=ropa");
  });
  await page.getByLabel("Buscar en VICINO").press("Enter");
  await page.getByLabel("Buscar vacío").press("Enter");
  await page.getByRole("button", { name: "Aplicar filtros" }).click();
  await page.getByRole("link", { name: "Resultado tenis" }).click();
  await page.getByRole("link", { name: "Resultado tenis" }).click({ button: "middle" });
  await page.evaluate(() => (window as Ensayo).montarRuta("/buscar?category=ropa&page=2"));
  await expect.poll(() => page.evaluate(() => (window as Ensayo).llamadas
    .filter(l => l.nombre === "registrar_interaccion_panel").map(l => l.args.p_evento))).toEqual([
    "buscar:vista",
    "buscar:ejecutar_busqueda",
    "buscar:aplicar_filtros",
    "buscar:abrir_publicacion",
    "buscar:abrir_publicacion",
  ]);
  const busquedas = await page.evaluate(() => (window as Ensayo).llamadas.filter(l => l.nombre === "registrar_busqueda_categoria_panel"));
  expect(busquedas).toHaveLength(1);
  expect(busquedas[0]?.args.p_categoria).toBe("ropa");
  const aperturas = await page.evaluate(() => (window as Ensayo).llamadas.filter(l => l.args.p_evento === "buscar:abrir_publicacion"));
  expect(aperturas.every(l => l.args.p_publicacion_id === undefined)).toBe(true);
});

test("Buscar envía la categoría de los resultados y conserva la sesión al cambiar de filtro", async ({ page }) => {
  const llamadas = () => page.evaluate(() => (window as Ensayo).llamadas.filter(l => l.nombre === "registrar_busqueda_categoria_panel"));
  const ruta = (href: string) => page.evaluate(url => (window as Ensayo).montarRuta(url), href);
  await ruta("/buscar?category=hogar&q=texto-privado");
  await expect.poll(async () => (await llamadas()).length).toBe(1);
  await ruta("/buscar?category=hogar&sort=price_asc");
  await ruta("/buscar?category=comida&page=2");
  await ruta("/buscar?category=comida&q=otro-texto-privado");
  await expect.poll(async () => (await llamadas()).map(l => l.args.p_categoria)).toEqual(["hogar", "comida"]);
  const categorias = await llamadas();
  expect(categorias[0].args).toEqual({ p_categoria: "hogar", p_sesion_id: categorias[1].args.p_sesion_id });
  expect(categorias[1].args).toEqual({ p_categoria: "comida", p_sesion_id: categorias[0].args.p_sesion_id });
});

test("Buscar conserva la captura general mientras falta la migración de categorías", async ({ page }) => {
  await page.evaluate(() => {
    const prueba = window as Ensayo;
    prueba.categoriasActivas = false;
    prueba.montarRuta("/buscar?category=hogar");
  });
  const resumen = () => page.evaluate(() => {
    const { llamadas, consultasCaptura } = window as Ensayo;
    return { consultasCaptura,
      categorias: llamadas.filter(l => l.nombre === "registrar_busqueda_categoria_panel").length,
      generales: llamadas.filter(l => l.nombre === "registrar_interaccion_panel").length };
  });
  await expect.poll(resumen).toEqual({ consultasCaptura: 1, categorias: 1, generales: 1 });
  await page.getByRole("button", { name: "Favorito" }).click();
  await expect.poll(resumen).toEqual({ consultasCaptura: 1, categorias: 1, generales: 2 });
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

test("Datos navega a confirmaciones de venta y muestra solo cifras agregadas", async ({ page }) => {
  await page.evaluate(() => (window as Ensayo).montarInforme());
  await page.getByRole("link").filter({ has: page.getByText("Chat", { exact: true }) }).click();
  await page.getByRole("link", { name: "Confirmaciones de venta", exact: true }).click();
  await expect(page).toHaveURL(/seccion=chat&subseccion=confirmaciones-de-venta$/);
  await expect(page.getByRole("heading", { name: "Confirmaciones de venta" })).toBeVisible();
  const acciones = page.getByRole("region", { name: "Acciones" });
  await acciones.getByText("Abrir Confirmar venta", { exact: true }).click();
  await expect(acciones.getByText("16 pulsaciones")).toBeVisible();
  const resultados = page.getByRole("region", { name: "Resultados registrados" });
  await expect(resultados.getByRole("listitem").filter({ hasText: "Ventas completadas" })).toContainText("5 vendedores únicos");
  await expect(resultados.getByRole("listitem").filter({ hasText: "Confirmadas por el vendedor" })).toContainText("Muestra insuficiente");
  await expect(page.getByRole("textbox", { name: "@usuario" })).toHaveCount(0);
  await page.getByRole("link", { name: "Volver a Chat" }).click();
  await expect(page.getByRole("heading", { name: "Chat", exact: true })).toBeVisible();
});

test("identifica la confirmación de venta y distingue comentar de publicar en Comunidad", async ({ page }) => {
  await page.evaluate(() => (window as Ensayo).montarRuta("/chat/prueba"));
  await page.getByRole("button", { name: "Confirmar venta" }).click();
  await page.evaluate(() => (window as Ensayo).montarRuta("/comunidades/campus"));
  await page.getByRole("button", { name: "Comentar", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as Ensayo).llamadas.map(({ args }) => args.p_evento))).toEqual([
    "chat:vista", "chat:abrir_confirmacion_venta", "comunidades:vista", "comunidades:comentar_comunidad",
  ]);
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
  await page.getByText("Pulsar Publicar", { exact: true }).click();
  await expect(page.getByRole("region", { name: "Acciones" }).getByText("11", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Resultados registrados" }).getByText("6", { exact: true })).toBeVisible();
  await expect(page.getByText("Última hora con datos")).toBeVisible();
});

test("Datos muestra Respuesta en 24 h, resultados de dominio en Solicitudes y captura controles Fase 2", async ({ page }) => {
  await page.evaluate(() => (window as Ensayo).montarInforme());
  await page.getByRole("link").filter({ has: page.getByText("Indicadores generales", { exact: true }) }).click();
  await expect(page.getByRole("heading", { name: "Respuesta a consultas en 24 h" })).toBeVisible();
  await expect(page.getByText("5 de 10 consultas · Mediana 2 h")).toBeVisible();

  await page.evaluate(() => (window as Ensayo).montarInforme());
  await page.getByRole("link").filter({ has: page.getByText("Solicitudes", { exact: true }) }).click();
  await page.getByRole("link", { name: "Ofertas y contacto", exact: true }).click();
  const resultados = page.getByRole("region", { name: "Resultados registrados" });
  await expect(resultados.getByRole("listitem").filter({ hasText: "Ofertas enviadas" })).toContainText("5 personas únicas");

  await page.evaluate(() => (window as Ensayo).montarRuta("/"));
  await page.getByRole("button", { name: "Ir a Solicitudes" }).click();
  await page.evaluate(() => (window as Ensayo).montarRuta("/?feed=solicitudes"));
  await page.getByRole("link", { name: "Escribirle" }).click();
  await page.evaluate(() => (window as Ensayo).montarRuta("/comunidades/campus"));
  await page.getByRole("button", { name: "Asistiré" }).click();
  await expect.poll(() => page.evaluate(() => (window as Ensayo).llamadas.map(({ args }) => args.p_evento))).toEqual([
    "inicio_vista", "inicio:ir_solicitudes", "solicitudes:vista", "solicitudes:aceptar_y_chatear", "comunidades:vista", "comunidades:asistir_evento",
  ]);
});
