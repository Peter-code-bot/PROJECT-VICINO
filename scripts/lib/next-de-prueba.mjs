/**
 * Una app chica sobre Next de verdad, compilada como la usa la gente: pantallas de la app y lo de afuera
 * de mentira. Es para lo que no ven las pruebas que simulan el enrutador. Nada sale de esta máquina.
 */
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { abrir, motores } from "./navegador.mjs";

const raiz = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const web = resolve(raiz, "apps/web");
const pide = createRequire(resolve(web, "package.json"));
const next = pide.resolve("next/dist/bin/next");
const entorno = { ...process.env, NEXT_TELEMETRY_DISABLED: "1", UPSTASH_REDIS_REST_URL: "", UPSTASH_REDIS_REST_TOKEN: "" };

const paquete = JSON.stringify({
  private: true,
  type: "module",
  dependencies: Object.fromEntries(["next", "react", "react-dom"].map((nombre) => [nombre, pide(`${nombre}/package.json`).version])),
});

const configuracion = (alias) => `
  import { resolve } from "node:path";
  const dobles = Object.fromEntries(Object.entries(${JSON.stringify(alias)}).map(([modulo, archivo]) => [modulo, resolve(process.cwd(), archivo)]));
  export default {
    agentRules: false,
    transpilePackages: ["@vicino/shared"],
    // La misma espera que apps/web/next.config.ts: de ella depende volver a entrar enseguida.
    experimental: { staleTimes: { dynamic: 30 } },
    webpack(config) {
      Object.assign(config.resolve.alias, { ...dobles, "@": ${JSON.stringify(web)} });
      // Un parche de patches/ no cambia la versión del paquete: sin esto se compila con lo de antes.
      if (config.cache) config.cache.buildDependencies = { ...config.cache.buildDependencies, vicino: [${JSON.stringify(resolve(raiz, "pnpm-lock.yaml"))}] };
      return config;
    },
  };`;

async function puertoLibre() {
  const sonda = createServer();
  await new Promise((listo) => sonda.listen(0, "127.0.0.1", listo));
  const { port } = sonda.address();
  await new Promise((listo) => sonda.close(listo));
  return port;
}

/** Compilada, como la usa la gente: con «next dev» no hay precarga de enlaces y Next se porta distinto. */
async function compilar(app) {
  await promisify(execFile)(process.execPath, [next, "build", "--webpack"], { cwd: app, env: entorno, windowsHide: true, maxBuffer: 20_000_000 })
    .catch((error) => { throw new Error(`No compiló:\n${error.stdout}\n${error.stderr}`); });
}

async function encender(app, port) {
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

/**
 * Compila la app chica, recorre los casos en el navegador y termina el proceso: 1 si alguno sale en rojo.
 * El primer argumento del guion elige los casos por su nombre.
 * @param {{
 *   carpeta: string,
 *   alias?: Record<string, string>,
 *   archivos: Record<string, string>,
 *   inicio: string,
 *   persona: (page: import("@playwright/test").Page) => Promise<object>,
 *   casos: Record<string, (alguien: any) => Promise<void>>,
 * }} prueba `carpeta` va en apps/web/test-results; `alias` cambia un módulo de la app por uno de `archivos`;
 *   `persona` recibe la página ya en `inicio` y regresa lo que usa cada caso.
 */
export async function recorre({ carpeta, alias = {}, archivos, inicio, persona, casos }) {
  const salida = resolve(web, "test-results", carpeta);
  const app = resolve(salida, "app-de-prueba");
  const solo = new RegExp(process.argv[2] ?? "", "i");
  const elegidos = Object.entries(casos).filter(([nombre]) => solo.test(nombre));
  if (!elegidos.length) throw new Error(`Ningún caso se llama así. Hay:\n${Object.keys(casos).join("\n")}`);
  await mkdir(salida, { recursive: true });
  for (const vieja of (await readdir(salida)).filter((nombre) => /^rojo-.*\.png$/.test(nombre))) await rm(resolve(salida, vieja));
  for (const [ruta, contenido] of Object.entries({ "package.json": paquete, "next.config.mjs": configuracion(alias), ...archivos })) {
    const destino = resolve(app, ruta);
    await mkdir(dirname(destino), { recursive: true });
    await writeFile(destino, contenido);
  }
  const desde = Date.now();
  const segundos = () => `${Math.round((Date.now() - desde) / 1000)} s`;
  await compilar(app);
  console.log(`compilada en ${segundos()}`);
  const port = await puertoLibre();
  const base = `http://127.0.0.1:${port}`;
  const { registro, apagar } = await encender(app, port);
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
          await page.goto(`${base}${inicio}`);
          await caso(await persona(page));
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
}
