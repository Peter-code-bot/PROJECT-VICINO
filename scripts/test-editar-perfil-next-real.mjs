/**
 * «Editar perfil» sobre el enrutador de Next de verdad. La página, el formulario y la acción son
 * los de la app; Supabase y Sentry son de mentira y nada sale de esta máquina.
 *
 * Cuida lo que no ven las pruebas que simulan el enrutador: después de guardar un dato, las
 * secciones siguen abriendo. Con lo abierto en la dirección («?seccion=»), Next volvía a pedir la
 * página al regresar, se quedaba con un hueco y el editor no respondía hasta recargar.
 *
 *   node scripts/test-editar-perfil-next-real.mjs [texto de los casos que se quieren]
 */
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { abrir, motores } from "./lib/navegador.mjs";

const raiz = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const web = resolve(raiz, "apps/web");
const pide = createRequire(resolve(web, "package.json"));
const salida = resolve(web, "test-results/editar-perfil-next-real");
const app = resolve(salida, "app-de-prueba");

const solo = new RegExp(process.argv[2] ?? "", "i");
const LISTA = "Editar perfil";
const CONTACTO = "Contacto y redes sociales";
const DATOS = "Datos personales";

const archivos = {
  "package.json": JSON.stringify({
    private: true,
    type: "module",
    dependencies: Object.fromEntries(["next", "react", "react-dom"].map((paquete) => [paquete, pide(`${paquete}/package.json`).version])),
  }),
  "next.config.mjs": `
    import { resolve } from "node:path";
    const doble = (archivo) => resolve(process.cwd(), archivo);
    export default {
      agentRules: false,
      transpilePackages: ["@vicino/shared"],
      // La misma espera que apps/web/next.config.ts: de ella depende volver a entrar enseguida.
      experimental: { staleTimes: { dynamic: 30 } },
      webpack(config) {
        Object.assign(config.resolve.alias, {
          "@/lib/supabase/server$": doble("supabase-servidor.js"),
          "@/lib/supabase/client$": doble("supabase-navegador.js"),
          "@sentry/nextjs$": doble("sentry.js"),
          "@": ${JSON.stringify(web)},
        });
        return config;
      },
    };`,
  "sentry.js": "export const captureException = () => {}; export const captureMessage = () => {}; export const addBreadcrumb = () => {};",
  "supabase-navegador.js": `
    const cliente = { auth: {
      getUser: async () => ({ data: { user: { id: "cuenta-de-ana" } }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    } };
    export const createClient = () => cliente;`,
  // Un perfil por visitante, en la memoria del servidor.
  "supabase-servidor.js": `
    import { cookies } from "next/headers";
    const perfiles = (globalThis.perfilesDePrueba ??= new Map());
    const nuevo = () => ({
      nombre: "Ana Estrada", bio: "Productos locales.", ubicacion: "Puebla", es_vendedor: true, seller_type: "business",
      nombre_negocio: "Casa Ana", trust_level: "nuevo", user_id: "ana", username: "ana_estrada", facebook_messenger: false,
    });
    const contesta = (data, count = 0) => {
      const cadena = new Proxy({}, {
        get: (_, metodo) => (metodo === "then" ? (bien, mal) => Promise.resolve({ data, error: null, count }).then(bien, mal) : () => cadena),
      });
      return cadena;
    };
    export async function createClient() {
      const quien = (await cookies()).get("quien")?.value ?? "nadie";
      if (!perfiles.has(quien)) perfiles.set(quien, nuevo());
      const perfil = perfiles.get(quien);
      return {
        auth: { getUser: async () => ({ data: { user: { id: "cuenta-de-ana", email: "ana@example.test" } }, error: null }) },
        from: (tabla) => contesta(tabla === "profiles" ? { ...perfil } : null, 2),
        rpc: (nombre, datos) => {
          if (nombre === "guardar_enlaces_negocio") Object.assign(perfil, datos.p_enlaces);
          return contesta(nombre === "tiene_confirmacion_visibilidad_vendedor" ? true : {});
        },
      };
    }`,
  "app/layout.jsx": "export default function Raiz({ children }) { return <html lang=\"es\"><body>{children}</body></html>; }",
  // El menú de la cabecera también lleva a «Editar perfil» estando dentro.
  "app/(marketplace)/layout.jsx": `
    import Link from "next/link";
    export default function Marco({ children }) { return <><Link href="/perfil/editar">Menú: Editar perfil</Link>{children}</>; }`,
  "app/(marketplace)/perfil/loading.jsx": "export default function Cargando() { return <p>Cargando perfil…</p>; }",
  "app/(marketplace)/perfil/page.jsx": `
    import Link from "next/link";
    import { cookies } from "next/headers";
    export default async function Perfil() {
      await cookies();
      return <main><h1>Mi perfil</h1><Link href="/perfil/editar">Editar perfil</Link></main>;
    }`,
  "app/(marketplace)/perfil/editar/loading.jsx": 'export { default } from "@/app/(marketplace)/perfil/editar/loading";',
  "app/(marketplace)/perfil/editar/page.jsx": 'export { default } from "@/app/(marketplace)/perfil/editar/page";',
};

/** Lo que hace una persona en su teléfono. */
function persona(page) {
  const titulo = (texto) => page.getByRole("heading", { level: 1, name: texto, exact: true }).waitFor({ timeout: 10_000 });
  const toca = (nombre) => page.getByRole("button", { name: nombre }).click({ timeout: 10_000 });
  const abre = async (seccion) => { await toca(seccion); await titulo(seccion); };
  return {
    page, titulo, toca, abre,
    entra: async () => { await page.getByRole("link", { name: LISTA, exact: true }).click(); await titulo(LISTA); },
    guardaWhatsApp: async () => {
      await abre(CONTACTO);
      await toca(/^WhatsApp/);
      await titulo("WhatsApp");
      await page.locator("#whatsapp_nacional").fill("2221234567");
      await toca("Guardar whatsapp");
      await titulo(CONTACTO);
      await page.getByText("Cambios guardados en WhatsApp.", { exact: true }).waitFor({ timeout: 10_000 });
    },
    veSuWhatsApp: () => page.getByRole("button", { name: /^WhatsApp.*2221234567/ }).waitFor({ timeout: 10_000 }),
  };
}

const casos = {
  "guardar, regresar con el atrás del teléfono y abrir otra sección": async ({ page, titulo, abre, guardaWhatsApp }) => {
    await guardaWhatsApp();
    await page.waitForTimeout(2_000);
    await page.goBack();
    await titulo(LISTA);
    await abre(DATOS);
  },
  "guardar, salir a Perfil y volver a entrar enseguida": async ({ page, toca, titulo, abre, entra, guardaWhatsApp, veSuWhatsApp }) => {
    await guardaWhatsApp();
    await page.waitForTimeout(2_000);
    await toca("Volver a Editar perfil");
    await titulo(LISTA);
    await toca("Volver al perfil");
    await titulo("Mi perfil");
    await entra();
    await abre(CONTACTO);
    await veSuWhatsApp();
  },
  "guardar y tocar otro dato mientras el servidor vuelve a dar la página": async ({ page, toca, titulo, guardaWhatsApp }) => {
    let lecturas = 0;
    let suelta;
    let avisa;
    const detenida = new Promise((seguir) => { suelta = seguir; });
    const segunda = new Promise((seguir) => { avisa = seguir; });
    await page.route((url) => url.pathname === "/perfil/editar", async (ruta) => {
      const peticion = ruta.request();
      if (peticion.method() === "GET" && peticion.headers().rsc && ++lecturas === 2) {
        avisa();
        await detenida;
      }
      return ruta.fallback();
    });
    await guardaWhatsApp();
    await Promise.race([segunda, page.waitForTimeout(600)]);
    await toca(/^Instagram/);
    suelta();
    await titulo("Instagram");
  },
  "regresar mientras se guarda: al contestar el servidor no regresa otra vez": async ({ page, abre, toca, titulo }) => {
    let suelta;
    const detenido = new Promise((seguir) => { suelta = seguir; });
    await page.route((url) => url.pathname === "/perfil/editar", async (ruta) => {
      if (ruta.request().method() === "POST") await detenido;
      return ruta.fallback();
    });
    await abre(CONTACTO);
    await toca(/^WhatsApp/);
    await titulo("WhatsApp");
    await page.locator("#whatsapp_nacional").fill("2221234567");
    await toca("Guardar whatsapp");
    await page.goBack();
    await titulo(CONTACTO);
    suelta();
    await page.getByText("Cambios guardados en WhatsApp.", { exact: true }).waitFor({ timeout: 10_000 });
    await page.waitForTimeout(800);
    await titulo(CONTACTO);
  },
  "guardar desde la sección y recargar: sigue en la sección": async ({ page, abre, toca, titulo }) => {
    await abre(CONTACTO);
    await page.getByRole("switch", { name: "Recibir mensajes por Messenger" }).click();
    await toca("Guardar cambios");
    await page.getByText(/^Cambios guardados en/).waitFor({ timeout: 10_000 });
    await page.waitForTimeout(1_000);
    await page.reload();
    await titulo(CONTACTO);
  },
  "guardar y recargar: sigue en la sección, y el atrás de Android sube un nivel sin preguntar": async ({ page, titulo, guardaWhatsApp, veSuWhatsApp }) => {
    await guardaWhatsApp();
    await page.reload();
    await titulo(CONTACTO);
    await veSuWhatsApp();
    await page.getByRole("switch", { name: "Recibir mensajes por Messenger" }).click();
    await page.getByRole("button", { name: "Guardar cambios" }).waitFor();
    const sigue = await page.evaluate(() => window.dispatchEvent(new Event("vicino:al-regresar", { cancelable: true })));
    assert.equal(sigue, true, "preguntó antes de subir un nivel dentro del editor");
    await page.goBack();
    await titulo(LISTA);
  },
  "el menú de la cabecera, dentro de una sección, regresa a la lista sin perder lo escrito": async ({ page, titulo, toca, abre }) => {
    const menu = () => page.getByRole("link", { name: "Menú: Editar perfil" }).click();
    await abre(DATOS);
    await menu();
    await titulo(LISTA);
    await abre(DATOS);
    await toca(/^Biografía/);
    await titulo("Biografía");
    await page.locator("#bio").fill("Lo que todavía no guardo");
    await menu();
    await titulo(LISTA);
    await abre(DATOS);
    await page.getByText("Lo que todavía no guardo").waitFor({ timeout: 10_000 });
  },
  "con la dirección a la que regresa «Entrar», el menú pregunta por lo escrito y abre la lista": async ({ page, titulo, toca }) => {
    await page.goto(new URL("/perfil/editar?seccion=datos-personales&campo=bio", page.url()).href);
    await titulo("Biografía");
    await toca("Volver a la sección");
    await titulo(DATOS);
    await toca(/^Nombre/);
    await titulo("Nombre");
    await page.locator("#nombre").fill("Ana que no guardó");
    await page.getByRole("link", { name: "Menú: Editar perfil" }).click();
    await toca("Salir sin guardar");
    await titulo(LISTA);
  },
  "sin guardar: atrás y adelante van de uno en uno y recargar conserva lo abierto": async ({ page, titulo, toca, abre }) => {
    await abre(CONTACTO);
    await toca(/^WhatsApp/);
    await titulo("WhatsApp");
    await page.reload();
    await titulo("WhatsApp");
    await page.goBack();
    await titulo(CONTACTO);
    await page.goBack();
    await titulo(LISTA);
    await page.goForward();
    await titulo(CONTACTO);
    await toca("Volver a Editar perfil");
    await titulo(LISTA);
    await page.goBack();
    await titulo("Mi perfil");
  },
};

async function puertoLibre() {
  const sonda = createServer();
  await new Promise((listo) => sonda.listen(0, "127.0.0.1", listo));
  const { port } = sonda.address();
  await new Promise((listo) => sonda.close(listo));
  return port;
}

const entorno = { ...process.env, NEXT_TELEMETRY_DISABLED: "1", UPSTASH_REDIS_REST_URL: "", UPSTASH_REDIS_REST_TOKEN: "" };
const next = pide.resolve("next/dist/bin/next");

/** Compilada, como la usa la gente: con «next dev» no hay precarga de enlaces y Next se porta distinto. */
async function compilar() {
  await promisify(execFile)(process.execPath, [next, "build", "--webpack"], { cwd: app, env: entorno, windowsHide: true, maxBuffer: 20_000_000 })
    .catch((error) => { throw new Error(`No compiló:\n${error.stdout}\n${error.stderr}`); });
}

async function encender(port) {
  const servidor = spawn(process.execPath, [next, "start", "--hostname", "127.0.0.1", "--port", String(port)], {
    cwd: app,
    env: entorno,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const registro = [];
  for (const flujo of [servidor.stdout, servidor.stderr]) flujo.on("data", (parte) => registro.push(parte.toString()));
  await new Promise((listo, falla) => {
    const tope = setTimeout(() => falla(new Error(`Next no encendió: ${registro.join("")}`)), 60_000);
    servidor.stdout.on("data", () => { if (registro.join("").includes("Ready in")) { clearTimeout(tope); listo(); } });
    servidor.on("error", falla);
    servidor.on("exit", (codigo) => falla(new Error(`Next se cerró (${codigo}): ${registro.join("")}`)));
  });
  const apagar = async () => {
    if (process.platform === "win32") await promisify(execFile)("taskkill", ["/PID", String(servidor.pid), "/T", "/F"], { windowsHide: true }).catch(() => servidor.kill());
    else servidor.kill("SIGTERM");
  };
  return { registro, apagar };
}

const elegidos = Object.entries(casos).filter(([nombre]) => solo.test(nombre));
if (!elegidos.length) throw new Error(`Ningún caso se llama así. Hay:\n${Object.keys(casos).join("\n")}`);
await mkdir(salida, { recursive: true });
for (const vieja of (await readdir(salida)).filter((nombre) => /^rojo-.*\.png$/.test(nombre))) await rm(resolve(salida, vieja));
for (const [ruta, contenido] of Object.entries(archivos)) {
  const destino = resolve(app, ruta);
  await mkdir(dirname(destino), { recursive: true });
  await writeFile(destino, contenido);
}
const desde = Date.now();
const segundos = () => `${Math.round((Date.now() - desde) / 1000)} s`;
await compilar();
console.log(`compilada en ${segundos()}`);
const port = await puertoLibre();
const base = `http://127.0.0.1:${port}`;
const { registro, apagar } = await encender(port);
let rojos = 0;
try {
  for (const [motor, tipo] of motores(pide("@playwright/test"))) {
    const navegador = await abrir(tipo);
    for (const [nombre, caso] of elegidos) {
      const contexto = await navegador.newContext({ viewport: { width: 375, height: 812 }, hasTouch: true });
      await contexto.addCookies([{ name: "quien", value: `${motor}-${Object.keys(casos).indexOf(nombre)}`, url: base }]);
      const page = await contexto.newPage();
      const errores = [];
      page.on("pageerror", (error) => errores.push(error.message));
      await page.route("**/*", (ruta) => (ruta.request().url().startsWith(base) ? ruta.continue() : ruta.abort()));
      try {
        await page.goto(`${base}/perfil`);
        const alguien = persona(page);
        await alguien.entra();
        await caso(alguien);
        assert.deepEqual(errores, []);
        console.log(`PASA  ${motor} · ${nombre}`);
      } catch (error) {
        rojos += 1;
        const visto = await page.locator("body").innerText().catch(() => "");
        console.log(`ROJO  ${motor} · ${nombre}\n      ${error.message.split("\n")[0]}\n      en pantalla: ${visto.replace(/\s+/g, " ").slice(0, 160)}`);
        await page.screenshot({ path: resolve(salida, `rojo-${motor}-${rojos}.png`) }).catch(() => {});
      }
      await contexto.close();
    }
    await navegador.close();
  }
} finally {
  await apagar();
  await writeFile(resolve(salida, "servidor.log"), registro.join(""));
}
console.log(rojos ? `${rojos} en rojo; detalle en ${salida}` : `Todo pasa, en ${segundos()}`);
process.exit(rojos ? 1 : 0);
