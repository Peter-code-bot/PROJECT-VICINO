/**
 * Buscar una comunidad por su nombre, pasársela a alguien y eliminarla, en Chrome con los componentes y el CSS de
 * verdad: en un teléfono y en una pantalla grande, en claro y en oscuro. Solo se sustituyen las acciones del servidor,
 * la navegación y lo que no se prueba aquí; no hay cuentas ni red.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { abrir } from "./lib/navegador.mjs";

const web = path.resolve("apps/web");
const req = createRequire(path.join(web, "package.json"));
const esbuild = req(req.resolve("esbuild", { paths: [req.resolve("tsx")] }));
/** Los tipos de Playwright solo se encuentran desde apps/web: se toman de un ayudante de sus pruebas. */
type Pagina = Parameters<typeof import("../apps/web/tests/helpers/products").findVisitorProductSlug>[0];
type Pieza = ReturnType<Pagina["locator"]>;
const { chromium, expect } = req("@playwright/test");

const ORIGEN = "https://comunidades.invalid";
const ETIQUETA = "Busca una comunidad por su nombre";
const ANCHOS = [360, 375, 1280];
const NOMBRE_LARGO = "NombreSinEspaciosTanLargoQueSeSaldriaDeLaPantallaDeUnTelefono";

const SUSTITUTOS: Record<string, string> = {
  "@sentry/nextjs": "export const getClient=()=>undefined;export const captureException=()=>{};export const captureMessage=()=>{};",
  "next/navigation": "export const useRouter=()=>window.prueba.router;",
  "next/link": "export default function Link({prefetch,...props}){return <a {...props}/>;}",
  "@/lib/haptics": "export const hapticLight=async()=>{};export const hapticMedium=async()=>{};export const hapticSelection=async()=>{};",
  "@/lib/geo/location-storage": "export const readLocation=()=>null;",
  "@/hooks/useGeolocation": "export const useGeolocation=()=>({state:{status:'idle'},request:()=>{}});",
  "@/lib/supabase/client": "export const createClient=()=>({});",
  "@/components/home/hoja-de-zona": "export const ElegirZona=()=>null;",
  "./muro-comunidad": "export const MuroComunidad=()=>null;",
  "./fundar-drawer": "export const FundarDrawer=()=>null;",
  "./publicaciones-guardadas": "export const AccesoPublicacionesGuardadas=()=>null;export const PublicacionesGuardadas=()=>null;",
  "@/app/(marketplace)/comunidades/actions": `
    export const cancelarSolicitud=async()=>({data:{}});
    export const alternarMembresia=id=>window.prueba.entrar(id);
    export const solicitarUnion=async()=>({data:{}});export const cancelarSolicitudPropia=async()=>({data:{}});
    export const archivarComunidad=async()=>({data:{}});`,
  "@/lib/net/segundo-plano": `const acciones={cargarDescubrir:async()=>({items:[]}),buscarComunidades:pedido=>window.prueba.buscar(pedido)};
    export const enSegundoPlano=accion=>acciones[accion];`,
  "@/app/(marketplace)/comunidades/acciones-mando": "export const pasarComunidad=pedido=>window.prueba.pasar(pedido);",
};

const ENTRADA = `
  import { useState } from "react";
  import { createRoot } from "react-dom/client";
  import { MuroSesionProvider } from "./components/auth/muro-sesion";
  import { ComunidadesFeed } from "./components/comunidades/comunidades-feed";
  import { EliminarComunidad } from "./components/comunidades/admin/eliminar-comunidad";
  import { PasarComunidad } from "./components/comunidades/admin/pasar-comunidad";
  import { usePadron } from "./components/comunidades/admin/use-padron";

  const id = (n) => "20000000-0000-4000-8000-" + String(n).padStart(12, "0");
  const comun = { descripcion: null, miembros_count: 3, publicaciones_count: 2, ultima_publicacion_at: null, categoria_id: "comunidad-vecinal",
    foto_url: null, distancia_m: 500, es_privada: false, soy_miembro: false, mi_rol: "", solicitud_pendiente: false, puedo_entrar: true };
  const privada = { es_privada: true, puedo_entrar: false };
  const RESULTADOS = [
    { ...comun, id: id(1), nombre: "Vecinos de Angelópolis" },
    { ...comun, ...privada, id: id(2), nombre: "Vecinos-de-un-nombre-largo-sin-espacios!", solicitud_pendiente: true, distancia_m: null },
    { ...comun, id: id(3), nombre: "Vecinos de La Paz", soy_miembro: true, mi_rol: "owner" },
    { ...comun, ...privada, id: id(4), nombre: "Vecinos en privado" },
  ];
  const persona = (n, nombre, role) => ({ user_id: id(n), nombre, role, foto: null, joined_at: "2026-12-01T08:00:00Z" });
  const PERSONAS = [persona(9, "Yo", "owner"), persona(11, "Ana", "member"), persona(12, "${NOMBRE_LARGO}", "member"), persona(13, "Beto", "moderator")];

  window.prueba = {
    pedidos: [], rutas: [], mias: new Set(),
    router: { refresh: () => window.prueba.rutas.push("refresh"), replace: (r) => window.prueba.rutas.push(r), push() {} },
    buscar: async (pedido) => {
      window.prueba.pedidos.push(pedido);
      return { data: RESULTADOS.map((c) => (window.prueba.mias.has(c.id) ? { ...c, soy_miembro: true, mi_rol: "member" } : c)) };
    },
    /** Entra cuando lo dice la prueba. */
    entrar: (cual) => new Promise((listo) => {
      window.prueba.contestar = () => {
        window.prueba.mias.add(cual);
        listo({ data: { soy_miembro: true, miembros_count: 4, archivada: false } });
      };
    }),
    pasar: (pedido) => { window.prueba.pedidos.push(pedido); return new Promise((listo) => { window.prueba.contestar = listo; }); },
  };

  function Descubrir() {
    return <MuroSesionProvider haySesion={true}>
      <ComunidadesFeed user={{ id: id(9), nombre: "Yo", foto: null }} userLat={19.04} userLng={-98.2} initialTab="descubrir"
        muro={{ posts: [], cursor: null }} mias={[]} misSolicitudes={[]} cercanas={[{ ...comun, id: id(41), nombre: "La de cerca" }]}
        cuota={{ puede_fundar: true, siguiente_en: null, motivo: null }} />
    </MuroSesionProvider>;
  }
  function Administrar() {
    const [ver, setVer] = useState(true);
    const padron = usePadron("una", { items: PERSONAS, cursor: null });
    return <main className="mx-auto w-full max-w-lg space-y-7 px-4 pt-3 pb-28">
      {ver && <PasarComunidad communityId="una" miUserId={id(9)} padron={padron} onQuitar={() => setVer(false)} />}
      <EliminarComunidad communityId="una" nombre="🌳 Vecinos Unidos" />
    </main>;
  }
  const raiz = createRoot(document.getElementById("root"));
  window.montar = (que) => raiz.render(que === "administrar" ? <Administrar /> : <Descubrir />);
`;

/** Lo que se usa de esbuild, que llega con tsx y aquí no trae sus tipos. */
interface Empaquetador {
  onResolve: (cuales: { filter: RegExp }, hacer: (pieza: { path: string }) => unknown) => void;
  onLoad: (cuales: { filter: RegExp; namespace: string }, hacer: (pieza: { path: string }) => unknown) => void;
}

async function empaquetar(): Promise<string> {
  const salida = await esbuild.build({
    stdin: { contents: ENTRADA, loader: "tsx", resolveDir: web },
    bundle: true, write: false, platform: "browser", format: "iife", jsx: "automatic", tsconfig: path.join(web, "tsconfig.json"),
    define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" },
    plugins: [{
      name: "sustitutos",
      setup(build: Empaquetador) {
        build.onResolve({ filter: /.*/ }, ({ path: modulo }) =>
          Object.hasOwn(SUSTITUTOS, modulo) ? { path: modulo, namespace: "sustituto" } : undefined);
        build.onLoad({ filter: /.*/, namespace: "sustituto" }, ({ path: modulo }) => ({
          contents: SUSTITUTOS[modulo], loader: "tsx", resolveDir: web,
        }));
      },
    }],
  });
  return salida.outputFiles[0].text;
}

async function estilos(): Promise<string> {
  const postcss = createRequire(req.resolve("@tailwindcss/postcss"))("postcss");
  const archivo = path.join(web, "app/globals.css");
  return (await postcss([req("@tailwindcss/postcss")({ base: web })]).process(readFileSync(archivo, "utf8"), { from: archivo })).css;
}

/**
 * Desde su centro, 22 px para cada lado siguen siendo el botón: es lo que el dedo alcanza, no lo que se ve. Se sube antes
 * a media pantalla: también el último de la lista tiene que poder salir de abajo del botón de fundar.
 */
async function seTocaBien(boton: Pieza): Promise<void> {
  const fuera = await boton.evaluate((el) => {
    el.scrollIntoView({ block: "center", behavior: "instant" });
    const r = el.getBoundingClientRect();
    const [x, y] = [r.left + r.width / 2, r.top + r.height / 2];
    return [[0, -21.5], [0, 21.5], [-21.5, 0], [21.5, 0]].flatMap(([dx = 0, dy = 0]) => {
      const tocado = document.elementFromPoint(x + dx, y + dy);
      return el.contains(tocado) ? [] : [`${dx},${dy}: ${tocado?.outerHTML.slice(0, 160)}`];
    });
  });
  assert.deepEqual(fuera, [], `«${await boton.innerText()}» se toca en menos de 44 px`);
}

/** Si al botón le faltara ancho, su letrero se partiría en dos. */
const enUnRenglon = async (boton: Pieza): Promise<void> =>
  assert.equal(await boton.evaluate((el) => {
    const letrero = document.createRange();
    letrero.selectNodeContents(el.lastChild!);
    return letrero.getClientRects().length;
  }), 1, `«${await boton.innerText()}» no cabe en un renglón`);

const nadaSeSale = async (page: Pagina): Promise<void> =>
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, "la página se sale a lo ancho");

const cabe = async (pieza: Pieza): Promise<void> =>
  assert.equal(await pieza.evaluate((el) => el.scrollWidth <= el.clientWidth), true, "algo no cabe a lo ancho");

async function buscar(page: Pagina): Promise<void> {
  await page.evaluate("montar('descubrir')");
  const caja = page.getByRole("searchbox", { name: ETIQUETA });
  const cerca = page.getByRole("heading", { name: "La de cerca" });
  await expect(cerca).toBeVisible();
  const medidas = await caja.evaluate((el: HTMLInputElement) => {
    const lapiz = document.createElement("canvas").getContext("2d")!;
    const ejemplo = getComputedStyle(el, "::placeholder");
    lapiz.font = `${ejemplo.fontSize} ${ejemplo.fontFamily}`;
    // Aquí no está Inter, la letra de la app, que ocupa un 6 % más que la que se pinta en su lugar.
    const sobra = el.clientWidth - lapiz.measureText(el.placeholder).width * 1.06;
    return { letra: getComputedStyle(el).fontSize, alto: el.closest("label")!.offsetHeight, sobra };
  });
  // Con menos de 16 px, el iPhone acerca la pantalla al tocar la caja.
  assert.equal(medidas.letra, "16px");
  assert.ok(medidas.alto >= 44 && medidas.sobra >= 0, `la caja: ${JSON.stringify(medidas)}`);
  // Con el foco se marca la caja entera, y nada más ella.
  await caja.focus();
  assert.deepEqual(await caja.evaluate((el) => [el, el.closest("label")!].map((cual) => getComputedStyle(cual).outlineStyle)), ["none", "solid"]);

  await caja.fill("ve");
  await expect(page.getByRole("status").getByText("Escribe al menos 3 letras.")).toBeVisible();
  await expect(cerca).toBeVisible();

  await caja.pressSequentially("cinos");
  await expect(page.getByRole("status").getByText("4 comunidades")).toBeVisible();
  await expect(cerca).toHaveCount(0);
  assert.deepEqual(await page.evaluate("prueba.pedidos"), [{ texto: "vecinos", lat: 19.04, lng: -98.2 }]);

  const tarjetas = page.getByRole("listitem").filter({ has: page.locator("article") });
  await expect(tarjetas).toHaveCount(4);
  const cajas = await tarjetas.evaluateAll((filas) => filas.map((el) => el.getBoundingClientRect().toJSON() as DOMRect));
  assert.ok(cajas[0]!.top === cajas[1]!.top && cajas[2]!.top > cajas[1]!.top, "van de dos en dos");
  assert.ok(cajas.every((c) => Math.abs(c.width - cajas[0]!.width) < 1 && Math.abs(c.height - cajas[0]!.height) < 1), "todas miden lo mismo");
  await nadaSeSale(page);
  for (const tarjeta of await tarjetas.locator("article").all()) await cabe(tarjeta);

  await seTocaBien(tarjetas.nth(0).getByRole("button", { name: "Únete" }));
  await seTocaBien(tarjetas.nth(3).getByRole("button", { name: "Solicitar unirse" }));
  await seTocaBien(tarjetas.nth(1).getByRole("button", { name: "Cancelar solicitud" }));
  await expect(tarjetas.nth(1)).toContainText("Solicitada");
  await enUnRenglon(tarjetas.nth(3).getByRole("button", { name: "Solicitar unirse" }));
  await expect(tarjetas.nth(2)).toContainText("Ya eres parte");
  await expect(tarjetas.nth(2).getByRole("button")).toHaveCount(0);

  await tarjetas.nth(0).getByRole("button", { name: "Únete" }).click();
  await expect(tarjetas.nth(0)).toContainText("Ya eres parte");
  // Si se sigue escribiendo antes de que eso conteste, la búsqueda lo espera: si no, volvería a decir «Únete».
  await caja.fill("vecinos d");
  await page.waitForTimeout(700);
  assert.equal(await page.evaluate("prueba.pedidos.length"), 1);
  await page.evaluate("prueba.contestar()");
  await expect(tarjetas.nth(0)).toContainText("Ya eres parte");
  assert.equal(await page.evaluate("prueba.pedidos.length"), 2);

  // Con el teclado: Enter lo esconde sin perder los resultados, y borrar regresa a la caja con la lista de cerca.
  await caja.focus();
  await page.keyboard.press("Enter");
  await expect(caja).not.toBeFocused();
  await expect(tarjetas).toHaveCount(4);
  await caja.focus();
  await page.keyboard.press("Tab");
  const borrar = page.getByRole("button", { name: "Borrar lo escrito" });
  await expect(borrar).toBeFocused();
  await seTocaBien(borrar);
  await page.keyboard.press("Enter");
  await expect(caja).toBeFocused();
  await expect(caja).toHaveValue("");
  await expect(cerca).toBeVisible();

  await page.evaluate("prueba.siempre = prueba.buscar; prueba.buscar = async () => { throw new TypeError('Failed to fetch'); }");
  await caja.fill("vecinos de");
  await expect(page.getByRole("alert")).toHaveText("Sin conexión. Revisa tu red e inténtalo de nuevo.");
  await page.evaluate("prueba.buscar = prueba.siempre");
  const reintentar = page.getByRole("button", { name: "Reintentar" });
  await seTocaBien(reintentar);
  await reintentar.click();
  await expect(tarjetas).toHaveCount(4);
}

async function pasar(page: Pagina): Promise<void> {
  await page.evaluate("montar('administrar')");
  const abrirla = page.getByRole("button", { name: "Pasar la comunidad" });
  await seTocaBien(abrirla);
  await nadaSeSale(page);

  await abrirla.focus();
  await page.keyboard.press("Enter");
  const lista = page.getByRole("dialog", { name: "¿A quién se la pasas?" });
  await expect(lista.getByRole("listitem")).toHaveCount(3);
  await expect(lista.getByRole("button", { name: "Beto, Moderador" })).toBeFocused();
  await cabe(lista);
  for (const boton of await lista.getByRole("button").all()) await seTocaBien(boton);

  // Al cambiar de paso el foco sigue dentro, y al cerrar vuelve a donde estaba.
  await page.keyboard.press("Enter");
  const pregunta = page.getByRole("dialog", { name: "¿Pasar la comunidad a Beto?" });
  await expect(pregunta).toBeVisible();
  assert.equal(await pregunta.evaluate((el) => el.contains(document.activeElement)), true);
  await pregunta.getByRole("button", { name: "Elegir a otra persona" }).click();
  await expect(lista).toBeVisible();
  assert.equal(await lista.evaluate((el) => el.contains(document.activeElement)), true);
  await page.keyboard.press("Escape");
  await expect(lista).toHaveCount(0);
  await expect(abrirla).toBeFocused();

  await abrirla.click();
  await lista.getByRole("button", { name: `${NOMBRE_LARGO}, Miembro` }).click();
  const larga = page.getByRole("dialog", { name: `¿Pasar la comunidad a ${NOMBRE_LARGO}?` });
  await cabe(larga);
  const confirmar = larga.getByRole("button", { name: "Pasar la comunidad" });
  // El segundo toque de un doble toque no la pasa: el botón tarda en despertar.
  await expect(confirmar).toBeDisabled();
  await expect(confirmar).toBeEnabled();
  for (const boton of [confirmar, larga.getByRole("button", { name: "Elegir a otra persona" })]) {
    await seTocaBien(boton);
    await enUnRenglon(boton);
  }
  await confirmar.click();
  await page.keyboard.press("Escape");
  await expect(larga).toBeVisible();
  await page.evaluate("prueba.contestar({ data: { mi_rol: 'moderator' } })");
  await expect(larga).toHaveCount(0);
  await expect(abrirla).toHaveCount(0);
  assert.deepEqual(await page.evaluate("[prueba.pedidos.at(-1), prueba.rutas]"), [
    { community_id: "una", user_id: "20000000-0000-4000-8000-000000000012" },
    ["refresh"],
  ]);
}

async function eliminar(page: Pagina): Promise<void> {
  await page.evaluate("montar('administrar')");
  const abrirla = page.getByRole("button", { name: "Eliminar comunidad" });
  await seTocaBien(abrirla);
  await abrirla.click();
  const dialogo = page.getByRole("dialog", { name: "Eliminar 🌳 Vecinos Unidos" });
  const casilla = dialogo.getByLabel("Para confirmar, escribe Vecinos Unidos");
  const boton = dialogo.getByRole("button", { name: "Eliminar", exact: true });
  await casilla.fill("vecinos");
  await expect(dialogo.getByRole("status")).toHaveText("Falta: Unidos");
  await expect(casilla).toHaveAccessibleDescription("Falta: Unidos");
  await expect(boton).toBeDisabled();
  await cabe(dialogo);
  await casilla.fill("vecinos unidos");
  await expect(boton).toBeEnabled();
  await seTocaBien(boton);
  await seTocaBien(dialogo.getByRole("button", { name: "Cancelar" }));
}

async function main(): Promise<void> {
  const [script, css] = await Promise.all([empaquetar(), estilos()]);
  const navegador = await abrir(chromium);
  let bien = 0;
  try {
    for (const width of ANCHOS) {
      for (const tema of ["light", "dark"]) {
        for (const [nombre, prueba] of Object.entries({ buscar, pasar, eliminar })) {
          const page: Pagina = await navegador.newPage({ viewport: { width, height: 812 } });
          const fallos: string[] = [];
          page.on("pageerror", (fallo) => fallos.push(fallo.message));
          await page.route("**/*", (ruta) => (ruta.request().isNavigationRequest()
            ? ruta.fulfill({ contentType: "text/html", body: `<!doctype html><html lang="es" class="${tema}"><meta name="viewport" content="width=device-width,initial-scale=1"><body><div id="root" class="shell-relleno-inferior"></div></body></html>` })
            : ruta.abort()));
          await page.goto(ORIGEN);
          await page.addStyleTag({ content: css });
          await page.addScriptTag({ content: script });
          await prueba(page);
          assert.deepEqual(fallos, []);
          console.log(`PASS ${nombre} ${width}px ${tema}`);
          bien += 1;
          await page.close();
        }
      }
    }
    console.log(`COMUNIDADES_UI=${bien}/${bien} (Chrome; acciones del servidor sustituidas)`);
  } finally {
    await navegador.close();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
